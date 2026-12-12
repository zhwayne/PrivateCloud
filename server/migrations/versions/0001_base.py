"""根身份由显式初始化建立，本版本无业务表。"""

revision = "0001"
down_revision = None


def upgrade():
    pass


def downgrade():
    raise RuntimeError("请使用升级前快照恢复")
