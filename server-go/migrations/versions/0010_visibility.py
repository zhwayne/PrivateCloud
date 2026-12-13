"""图库归档与隐藏独立于设备元数据。"""
from pathlib import Path
from alembic import op

revision = "0010"
down_revision = "0009"
branch_labels = depends_on = None


def upgrade():
    schema = (Path(__file__).parents[2] / "schema.sql").read_text()
    ddl = schema.split("-- migration 0010\n")[1].split("-- migration ")[0]
    for statement in ddl.split(";"):
        if statement.strip():
            op.execute(statement)


def downgrade():
    if op.get_bind().exec_driver_sql(
        "SELECT 1 FROM asset WHERE hidden=1 OR archived=1 OR adjusted_taken IS NOT NULL LIMIT 1"
    ).first():
        raise RuntimeError("已有归档或隐藏记录，请使用升级前快照")
    op.drop_index("library_visible")
    op.drop_column("asset", "adjusted_taken")
    op.drop_column("asset", "hidden")
    op.drop_column("asset", "archived")
