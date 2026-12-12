"""独立解码进程。只通过继承的输入和输出文件描述符传递图像。"""

import resource
import sys

from PIL import Image, ImageOps
from pillow_heif import register_heif_opener


def main():
    resource.setrlimit(resource.RLIMIT_CPU, (8, 8))
    resource.setrlimit(resource.RLIMIT_FSIZE, (4 * 1024**2, 4 * 1024**2))
    register_heif_opener()
    # 默认插件还支持带外部引用的文档。限定静态栅格格式，并在像素解码前检查尺寸。
    with Image.open(sys.stdin.buffer, formats=("JPEG", "PNG", "HEIF")) as image:
        if image.width * image.height > 24_000_000 or getattr(
            image, "is_animated", False
        ):
            raise SystemExit(2)
        image.thumbnail((1600, 1600))
        output = ImageOps.exif_transpose(image).convert("RGB")
        # 烘焙方向后丢弃元数据，避免预览携带定位信息。
        output.info.clear()
        output.save(sys.stdout.buffer, format="JPEG", quality=85)


if __name__ == "__main__":
    main()
