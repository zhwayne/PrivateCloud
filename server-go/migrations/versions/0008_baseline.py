"""已有的 Go 0008 数据库是版本链起点。更早版本请使用 cloud migrate。"""
revision = "0008"
down_revision = None
branch_labels = depends_on = None


def upgrade():
    raise RuntimeError("需要通过 Go 服务端初始化或迁移到 0008")


def downgrade():
    raise RuntimeError("不支持移除 0008 基线")
