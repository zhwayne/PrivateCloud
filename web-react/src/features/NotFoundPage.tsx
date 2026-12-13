import { Link } from "react-router-dom";
import { Button, Empty } from "@douyinfe/semi-ui";
import { useDocumentTitle } from "@/lib/useDocumentTitle";

export function NotFoundPage() {
  useDocumentTitle("页面不存在");
  return (
    <div
      style={{
        display: "flex",
        height: "100%",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
      }}
    >
      <Empty
        title="页面不存在"
        description="地址可能已失效，或者这一项已经被删除。"
      >
        <Link to="/files">
          <Button theme="solid" type="primary">
            返回文件
          </Button>
        </Link>
      </Empty>
    </div>
  );
}
