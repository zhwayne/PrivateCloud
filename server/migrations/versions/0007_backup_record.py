from alembic import op

revision = "0007"
down_revision = "0006"


def upgrade():
    op.execute("""CREATE TABLE backup_record(
        snapshot TEXT PRIMARY KEY NOT NULL, files INTEGER NOT NULL,
        same_volume INTEGER NOT NULL, issues INTEGER NOT NULL)""")


def downgrade():
    raise RuntimeError("请使用升级前快照恢复")
