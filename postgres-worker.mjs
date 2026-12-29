import { parentPort, workerData } from 'node:worker_threads';
import pg from 'pg';

const { port,memory,url } = workerData;
const safeNumber = value => {
  const result = Number(value);
  if (!Number.isSafeInteger(result)) throw new Error('Valor inteiro fora do intervalo suportado');
  return result;
};
pg.types.setTypeParser(20,safeNumber);
pg.types.setTypeParser(1700,safeNumber);
const client = new pg.Client({connectionString:url,connectionTimeoutMillis:5000,statement_timeout:12000,lock_timeout:10000});
client.on('error',error=>console.error('Conexão PostgreSQL:',error.code ?? error.name));
let connected;
parentPort.on('message',async ({sql,params})=>{
  let reply;
  try {
    connected ??= client.connect();
    await connected;
    const result = await client.query(sql,params);
    const last = Array.isArray(result) ? result.at(-1) : result;
    reply = {rows:last?.rows ?? [],rowCount:last?.rowCount ?? 0};
  } catch (error) {
    reply = {error:{message:error.message,code:error.code}};
  }
  port.postMessage(reply);
  Atomics.store(memory,0,1);
  Atomics.notify(memory,0);
});
