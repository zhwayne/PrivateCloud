"""云端相册与资产回收站，离线升级前停止服务并保存快照。"""
from pathlib import Path
from alembic import op

revision = "0009"
down_revision = "0008"
branch_labels = depends_on = None


def upgrade():
    schema = (Path(__file__).parents[2] / "schema.sql").read_text()
    ddl = schema.split("-- migration 0009\n")[1].split("-- migration ")[0]
    for statement in ddl.split(";"):
        if statement.strip():
            op.execute(statement)


def downgrade():
    # 旧服务无法识别删除标记，禁止回退后重现已删除的资产。
    if op.get_bind().exec_driver_sql(
        "SELECT 1 FROM asset WHERE trashed<>0 OR caption<>'' UNION ALL SELECT 1 FROM album_cover LIMIT 1"
    ).first():
        raise RuntimeError("已有新版业务数据，请使用升级前快照")
    op.drop_table("album_cover")
    op.drop_index("member_order")
    op.drop_index("asset_trash")
    op.drop_column("asset", "caption")
    op.drop_column("asset", "trashed")
