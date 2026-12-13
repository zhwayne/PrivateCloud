"""仅接受调用方已经隔离、加锁并开启事务的连接。"""
from alembic import context

connection = context.config.attributes["connection"]
context.configure(connection=connection)
with context.begin_transaction():
    context.run_migrations()
