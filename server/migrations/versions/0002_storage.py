from alembic import op

revision = "0002"
down_revision = "0001"


def upgrade():
    op.execute("""CREATE TABLE upload(
      id TEXT PRIMARY KEY NOT NULL, owner TEXT NOT NULL, target TEXT NOT NULL,
      size INTEGER NOT NULL CHECK(size>=0), offset INTEGER NOT NULL DEFAULT 0 CHECK(offset BETWEEN 0 AND size),
      digest TEXT, expires INTEGER NOT NULL, result TEXT,
      state TEXT NOT NULL DEFAULT 'open' CHECK(state IN
        ('open','publishing','conflict','completed','cancelled','corrupt','expired'))
    )""")
    op.execute("CREATE INDEX upload_expiry ON upload(state,expires)")
    op.execute("""CREATE TABLE chunk(
      upload_id TEXT NOT NULL REFERENCES upload(id), start INTEGER NOT NULL,
      length INTEGER NOT NULL CHECK(length>0), digest TEXT NOT NULL,
      PRIMARY KEY(upload_id,start)
    )""")
    op.execute("""CREATE TABLE blob(
      id TEXT PRIMARY KEY NOT NULL REFERENCES upload(id), size INTEGER NOT NULL,
      digest TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('ready','missing','deleting'))
    )""")


def downgrade():
    raise RuntimeError("请使用升级前快照恢复")
