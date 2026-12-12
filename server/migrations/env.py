from alembic import context

from cloud.database import Settings, locked_engine

with (
    locked_engine(Settings.load(), migrating=True) as engine,
    engine.begin() as connection,
):
    context.configure(connection=connection, transactional_ddl=True)
    context.run_migrations()
