"""按尺寸记录可重建的预览缓存。"""
from pathlib import Path
from alembic import op

revision = "0011"
down_revision = "0010"
branch_labels = depends_on = None


def upgrade():
    schema = (Path(__file__).parents[2] / "schema.sql").read_text()
    ddl = schema.split("-- migration 0011\n")[1].split("-- migration ")[0]
    for statement in ddl.split(";"):
        if statement.strip():
            op.execute(statement)


def downgrade():
    op.drop_table("preview_variant")
