-- Runs once, when the Postgres volume is first created.
-- One database per service, each with its own login. Passwords are local-only demo values.
-- CREATEDB is only for local development (Prisma migrate needs a shadow database).

CREATE ROLE workflow_user    LOGIN PASSWORD 'workflow_local_pw'    CREATEDB;
CREATE ROLE certificate_user LOGIN PASSWORD 'certificate_local_pw' CREATEDB;
CREATE ROLE worker_user      LOGIN PASSWORD 'worker_local_pw'      CREATEDB;

CREATE DATABASE workflow_db    OWNER workflow_user;
CREATE DATABASE certificate_db OWNER certificate_user;
CREATE DATABASE worker_db      OWNER worker_user;

-- A service's login must not be able to connect to another service's database.
REVOKE CONNECT ON DATABASE workflow_db    FROM PUBLIC;
REVOKE CONNECT ON DATABASE certificate_db FROM PUBLIC;
REVOKE CONNECT ON DATABASE worker_db      FROM PUBLIC;
GRANT CONNECT ON DATABASE workflow_db    TO workflow_user;
GRANT CONNECT ON DATABASE certificate_db TO certificate_user;
GRANT CONNECT ON DATABASE worker_db      TO worker_user;
