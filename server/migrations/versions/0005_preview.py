from alembic import op

revision = "0005"
down_revision = "0004"


def upgrade():
    # 同一不可变原件的多个副本共用预览，只在首次请求时解码。
    op.execute("""CREATE TABLE preview(
        blob TEXT PRIMARY KEY NOT NULL REFERENCES blob(id) ON DELETE CASCADE,
        state TEXT NOT NULL CHECK(state IN ('pending','running','ready','failed')),
        attempts INTEGER NOT NULL DEFAULT 0)""")
    op.execute(
        "INSERT INTO preview(blob,state) SELECT id,'pending' FROM blob WHERE state='ready'"
    )
    op.execute("""CREATE TRIGGER queue_preview AFTER INSERT ON blob BEGIN
        INSERT INTO preview(blob,state) VALUES(NEW.id,'pending'); END""")


def downgrade():
    raise RuntimeError("请使用升级前快照恢复")
