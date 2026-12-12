from alembic import op

revision = "0003"
down_revision = "0002"


def upgrade():
    op.execute(
        "CREATE TABLE account(id TEXT PRIMARY KEY NOT NULL, password TEXT NOT NULL)"
    )
    op.execute("""CREATE TABLE login(
        token TEXT PRIMARY KEY NOT NULL, owner TEXT NOT NULL REFERENCES account(id),
        device TEXT UNIQUE, label TEXT, expires INTEGER NOT NULL,
        refresh TEXT UNIQUE, refresh_until INTEGER, revoked INTEGER
    )""")


def downgrade():
    raise RuntimeError("请使用升级前快照恢复")
