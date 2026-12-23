import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import postgres from 'postgres';

// Never accept a database URL, existing container or caller-selected socket.
const image =
  'postgres:17-alpine@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325';
const docker = (...args) =>
  execFileSync('docker', args, { encoding: 'utf8' }).trim();

export async function localPostgres(t) {
  const parent = mkdtempSync(join(tmpdir(), 'tkac-'));
  const socket = join(parent, 'socket');
  mkdirSync(socket);
  // The parent stays private. Only its empty child is shared with postgres.
  chmodSync(socket, 0o777);
  let container;
  const clients = [];
  t.after(async () => {
    try {
      await Promise.all(clients.map((client) => client.end({ timeout: 2 })));
    } finally {
      if (container) docker('stop', '-t', '5', container);
      rmSync(parent, { recursive: true, force: true });
    }
  });
  container = docker(
    'run',
    '--rm',
    '-d',
    '--network',
    'none',
    '--tmpfs',
    '/var/lib/postgresql/data',
    '--tmpfs',
    '/tmp',
    '--mount',
    'type=bind,src=' + socket + ',dst=/local',
    '-e',
    'PGHOST=/local',
    '-e',
    'POSTGRES_HOST_AUTH_METHOD=trust',
    image,
    'postgres',
    '-c',
    'listen_addresses=',
    '-c',
    'unix_socket_directories=/local,/var/run/postgresql',
  );
  const run = (cmd, ...args) =>
    docker(
      'exec',
      '-u',
      'postgres',
      container,
      cmd,
      '-h',
      '/local',
      '-U',
      'postgres',
      ...args,
    );
  // Wait for the final server, not the entrypoint's temporary init server.
  for (let i = 0; i < 120; i++) {
    if (docker('exec', container, 'cat', '/proc/1/comm') === 'postgres') {
      try {
        if (run('pg_isready', '-q') === '') break;
      } catch {
        /* starting */
      }
    }
    await wait(250);
  }
  run('createdb', 'dummy');
  const connect = () => {
    const client = postgres({
      host: socket,
      path: join(socket, '.s.PGSQL.5432'),
      port: 5432,
      username: 'postgres',
      database: 'dummy',
      password: '',
      max: 1,
      ssl: false,
      prepare: false,
      connect_timeout: 3,
      idle_timeout: 0,
      max_lifetime: null,
    });
    clients.push(client);
    return client;
  };
  const sql = connect();
  const [server] =
    await sql`select version(),inet_server_addr() as addr,current_database() as db`;
  assert.equal(server.addr, null);
  assert.equal(server.db, 'dummy');
  t.diagnostic(server.version);
  const query = (db, stmt) =>
    run('psql', '-XAt', '-v', 'ON_ERROR_STOP=1', '-d', db, '-c', stmt);
  function restore(name) {
    run('pg_dump', '-Fc', '-f', '/tmp/' + name + '.dump', 'dummy');
    run('createdb', name);
    run(
      'pg_restore',
      '--exit-on-error',
      '--single-transaction',
      '-d',
      name,
      '/tmp/' + name + '.dump',
    );
  }
  return {
    sql,
    connect,
    exec: (stmt) => sql.unsafe(stmt).simple(),
    backupBefore() {
      restore('baseline');
      assert.equal(
        query(
          'baseline',
          "select to_regnamespace('scooter') is null, count(*) from rental_bookings where customer_email='historical@example.com'",
        ),
        't|1',
      );
    },
    rehearse() {
      restore('recovered');
      const summary = `select count(*),md5(string_agg(digest || md5(pdf),',' order by id)),
        (select count(*) from scooter.audit),(select count(*) from scooter.mail)
        from scooter.riders where signed is not null`;
      const expected = query('dummy', summary);
      assert.ok(Number(expected.split('|')[0]) > 0);
      assert.equal(query('recovered', summary), expected);
      // Exercise the non-destructive rollback only on the restored copy.
      query(
        'recovered',
        `begin;
        revoke usage on schema scooter from scooter_worker;
        drop trigger scooter_confirmation on public.rental_bookings;
        commit;`,
      );
      assert.equal(query('recovered', summary), expected);
      assert.equal(
        query(
          'recovered',
          `select has_schema_privilege('scooter_worker','scooter','usage'),
        exists(select from pg_trigger where tgname='scooter_confirmation')`,
        ),
        'f|f',
      );
      assert.equal(
        query('recovered', 'select count(*) from rental_bookings'),
        query('dummy', 'select count(*) from rental_bookings'),
      );
    },
  };
}
