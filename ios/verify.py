"""仅在新建的模拟器和临时 Go 根上运行，退出时销毁两者。"""
from pathlib import Path
import hashlib, json, os, plistlib, secrets, shutil, socket, subprocess, tempfile, time, urllib.request

ios = Path(__file__).resolve().parent
server = ios.parent / "server-go"
run = subprocess.check_call
output = subprocess.check_output
sim = ["xcrun", "simctl"]


def verify(tmp, device):
    dest = ["-destination", "platform=iOS Simulator,id=" + device]
    products = tmp / "DerivedData/Build/Products"
    run(["xcodebuild", "-quiet", "-project", "PrivateCloud.xcodeproj", "-scheme",
         "PrivateCloud", "-derivedDataPath", tmp / "DerivedData", *dest, "build-for-testing"], cwd=ios)
    run([*sim, "bootstatus", device, "-b"])
    if os.environ.get("PC_DARK"):
        run([*sim, "ui", device, "appearance", "dark"])
    run([*sim, "install", device, products / "Debug-iphonesimulator/PrivateCloud.app"])
    # UI 场景只验证备份与浏览链路；照片系统授权在自动化环境预先授予，人工流程另行核对。
    # 仅为本次创建的隔离模拟器授权，测试宿主重新安装时权限可能被重置。
    run([*sim, "privacy", device, "grant", "photos", "com.zhwayne.privatecloud.iphone"])
    sample = tmp / "sample.jpg"
    run([server / ".tools/ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i",
         "testsrc2=size=640x360", "-frames:v", "1", sample])
    # 用合成测试图覆盖首屏，避免将模拟器自带样张放入视觉回归资料。
    for i in range(15):
        run([server / ".tools/ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i",
             "gradients=size=480x480:n=3:seed=" + str(i + 1), "-frames:v", "1", tmp / f"image{i}.jpg"])
    run([*sim, "addmedia", device, *sorted(tmp.glob("*.jpg"))], timeout=150)
    binary = tmp / "cloud"
    run(["go", "build", "-o", binary, "./cmd/cloud"], cwd=server)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = str(sock.getsockname()[1])
    env = {k: v for k, v in os.environ.items() if not k.startswith("PC_")}
    env.update(PC_ENV="test", PC_ROOT=str(tmp / "root"), PC_HOST="127.0.0.1", PC_PORT=port)
    env["PC_IDENTITY"] = output([binary, "init"], cwd=server, env=env, text=True).strip()
    proc = subprocess.Popen([binary, "serve"], cwd=server, env=env)
    origin = "http://127.0.0.1:" + port
    password = secrets.token_hex(12)
    testfile = products / (secrets.token_hex(8) + ".xctestrun")
    try:
        for _ in range(100):
            if proc.poll() is not None:
                raise RuntimeError("隔离服务未启动")
            try:
                urllib.request.urlopen(origin + "/api/v1/health", timeout=1).close()
                break
            except OSError:
                time.sleep(.1)
        else:
            raise RuntimeError("健康检查失败")
        request = urllib.request.Request(origin + "/api/v1/setup",
            json.dumps({"password": password}).encode(), {"Origin": origin, "Content-Type": "application/json"})
        urllib.request.urlopen(request).close()
        config = plistlib.loads(max(products.glob("PrivateCloud*.xctestrun"), key=lambda f: f.stat().st_mtime).read_bytes())
        targets = os.environ.get("PC_TARGETS", "CloudTests,CloudUITests").split(",")
        for target in targets:
            config[target].setdefault("EnvironmentVariables", {}).update(PC_ISOLATED_URL=origin, PC_FIXTURE=password, PC_SAMPLE=hashlib.sha256(sample.read_bytes()).hexdigest())
        testfile.write_bytes(plistlib.dumps(config))
        result = Path(tempfile.mkdtemp()) / "Cloud.xcresult"
        print(result.parent, flush=True)
        targets = os.environ.get("PC_TARGETS", "CloudTests,CloudUITests").split(",")
        for target in targets:
            if target == "CloudUITests":
                run([*sim, "privacy", device, "grant", "photos", "com.zhwayne.privatecloud.iphone"])
            cmd = ["xcodebuild", "test-without-building", "-xctestrun", testfile, *dest,
                 "-parallel-testing-enabled", "NO", "-only-testing:" + target,
                 "-resultBundlePath", result.with_name(target + ".xcresult")]
            if os.environ.get("PC_ONLY"):
                cmd.append("-only-testing:" + os.environ["PC_ONLY"])
            with subprocess.Popen(cmd, cwd=ios, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True) as child:
                for line in child.stdout:
                    if "Type '" not in line:
                        print(line, end="", flush=True)
                if child.wait():
                    raise subprocess.CalledProcessError(child.returncode, cmd)
        # 可选导出本次截图附件，供界面复查留档；不参与断言。
        if os.environ.get("PC_SCREENS"):
            out = Path(os.environ["PC_SCREENS"])
            out.mkdir(parents=True, exist_ok=True)
            suffix = os.environ.get("PC_SHOTS_SUFFIX", "")
            for bundle in result.parent.glob("*.xcresult"):
                stage = Path(tempfile.mkdtemp())
                code = subprocess.call(["xcrun", "xcresulttool", "export", "attachments",
                                 "--path", str(bundle), "--output-path", str(stage)])
                manifest = stage / "manifest.json"
                if code or not manifest.exists():
                    print("截图导出失败", bundle.name, code, flush=True)
                    shutil.rmtree(stage)
                    continue
                saved = 0
                for test in json.loads(manifest.read_text()):
                    for item in test.get("attachments", []):
                        name = item.get("suggestedHumanReadableName", "").split("_")[0]
                        file = stage / item.get("exportedFileName", "")
                        if name.startswith("album-") and file.is_file():
                            shutil.copy(file, out / (name + suffix + ".png"))
                            saved += 1
                print("截图导出", bundle.name, saved, flush=True)
                shutil.rmtree(stage)
    finally:
        testfile.unlink(missing_ok=True)
        proc.terminate()
        proc.wait(timeout=15)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as temp:
        args = ["create", "PrivateCloudQA", os.getenv("PC_MODEL", "com.apple.CoreSimulator.SimDeviceType.iPhone-17")]
        if os.getenv("PC_RUNTIME"):
            args.append(os.environ["PC_RUNTIME"])
        device = output([*sim, *args], text=True).strip()
        try:
            verify(Path(temp).resolve(), device)
        finally:
            if os.environ.get("PC_KEEP"):
                print("保留模拟器：" + device, flush=True)
                subprocess.call([*sim, "shutdown", device])
            else:
                subprocess.call([*sim, "shutdown", device])
                run([*sim, "delete", device])
