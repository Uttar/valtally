import { createServer, type Socket } from 'node:net';

const frame = (type: string, payload = Buffer.alloc(0)) => {
  const header = Buffer.alloc(5);
  header.write(type);
  header.writeInt32BE(payload.length + 4, 1);
  return Buffer.concat([header, payload]);
};
const ready = () => frame('Z', Buffer.from('I'));

function row(name: string, value: string, oid: number) {
  const field = Buffer.alloc(18);
  field.writeInt32BE(oid, 6);
  field.writeInt16BE(-1, 10);
  field.writeInt32BE(-1, 12);
  const data = Buffer.alloc(6);
  data.writeInt16BE(1);
  data.writeInt32BE(Buffer.byteLength(value), 2);
  return Buffer.concat([
    frame('T', Buffer.concat([Buffer.from([0, 1]), Buffer.from(`${name}\0`), field])),
    frame('D', Buffer.concat([data, Buffer.from(value)])),
    frame('C', Buffer.from('SELECT 1\0')),
  ]);
}

/** Minimal PostgreSQL wire peer: real pg/pool/TCP, synthetic query results, then silence. */
export async function blackholedPostgres(
  phase: 'probe' | 'read' | 'commit' | 'rollback',
  rollbackCode = '40001',
) {
  let blocked!: () => void;
  const waiting = new Promise<void>((resolve) => {
    blocked = resolve;
  });
  let closed!: () => void;
  const disconnected = new Promise<void>((resolve) => {
    closed = resolve;
  });
  const sockets = new Set<Socket>();
  const queries: string[] = [];
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => {
      sockets.delete(socket);
      closed();
    });
    let input = Buffer.alloc(0),
      startup = true,
      silent = false,
      sql = '';
    const execute = () => {
      queries.push(sql);
      const target =
        phase === 'probe'
          ? sql.includes('pg_last_wal_replay_lsn')
          : phase === 'read'
            ? sql.includes('financial_result')
            : sql === phase;
      if (target) {
        silent = true;
        blocked();
        return;
      }
      if (phase === 'rollback' && sql.includes('financial_result')) {
        socket.write(
          frame('E', Buffer.from(`SERROR\0C${rollbackCode}\0Msynthetic database error\0\0`)),
        );
      } else if (sql.includes('pg_last_wal_replay_lsn')) {
        socket.write(row('ready', 't', 16));
      } else if (sql.includes('financial_result')) {
        socket.write(row('value', 'replica', 25));
      } else {
        socket.write(frame('C', Buffer.from('SELECT 0\0')));
      }
    };
    socket.on('data', (chunk) => {
      input = Buffer.concat([input, chunk]);
      while (!silent && input.length >= (startup ? 4 : 5)) {
        const length = input.readInt32BE(startup ? 0 : 1) + (startup ? 0 : 1);
        if (input.length < length) return;
        const message = input.subarray(0, length);
        input = input.subarray(length);
        if (startup) {
          startup = false;
          socket.write(Buffer.concat([frame('R', Buffer.alloc(4)), ready()]));
          continue;
        }
        const type = String.fromCharCode(message[0]!);
        if (type === 'Q') {
          sql = message.toString('utf8', 5, -1 + message.length);
          execute();
          if (!silent) socket.write(ready());
        }
        if (type === 'P') {
          const start = message.indexOf(0, 5) + 1;
          sql = message.toString('utf8', start, message.indexOf(0, start));
          socket.write(frame('1'));
        }
        if (type === 'B') socket.write(frame('2'));
        if (type === 'D') socket.write(frame('n'));
        if (type === 'E') execute();
        if (type === 'S' && !silent) socket.write(ready());
        if (type === 'X') socket.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing synthetic TCP address');
  return {
    get openConnections() {
      return sockets.size;
    },
    url: `postgres://synthetic:synthetic@127.0.0.1:${address.port}/synthetic?sslmode=disable`,
    waiting,
    disconnected,
    queries,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}
