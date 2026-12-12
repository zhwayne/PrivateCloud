from alembic import op

revision = "0004"
down_revision = "0003"


def upgrade():
    op.execute("""CREATE TABLE node(
        id TEXT PRIMARY KEY NOT NULL,owner TEXT NOT NULL REFERENCES account(id),
        parent TEXT REFERENCES node(id),name TEXT NOT NULL,name_key TEXT NOT NULL,
        blob TEXT REFERENCES blob(id), revision INTEGER NOT NULL DEFAULT 1,
        trashed INTEGER, created INTEGER NOT NULL,
        CHECK(parent IS NOT NULL OR (id=owner AND blob IS NULL AND trashed IS NULL))
    )""")
    op.execute(
        "CREATE UNIQUE INDEX active_name ON node(owner,parent,name_key) WHERE trashed IS NULL"
    )
    op.execute("CREATE INDEX blob_refs ON node(blob)")
    op.execute("CREATE INDEX trash_time ON node(owner,trashed)")
    op.execute(
        "INSERT INTO node(id,owner,name,name_key,created) SELECT id,id,'','',unixepoch() FROM account"
    )
    op.execute("""CREATE TRIGGER account_root AFTER INSERT ON account BEGIN
        INSERT INTO node(id,owner,name,name_key,created) VALUES(NEW.id,NEW.id,'','',unixepoch()); END""")
    op.execute("""CREATE TABLE replay(
        owner TEXT NOT NULL, scope TEXT NOT NULL, key TEXT NOT NULL, fingerprint TEXT NOT NULL, result TEXT NOT NULL,
        PRIMARY KEY(owner,scope,key))""")


def downgrade():
    raise RuntimeError("请使用升级前快照恢复")
