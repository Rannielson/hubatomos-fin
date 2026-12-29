import { DatabaseSync } from 'node:sqlite';
import { openPostgres } from './postgres.mjs';

const source = process.argv[2];
if (!source || !process.env.DATABASE_URL) {
  console.error('Uso: DATABASE_URL=... node migrate-sqlite.mjs <snapshot.sqlite>');
  process.exit(1);
}

const seeded = new Set(['charge_types','products']);
const quote = identifier => '"' + identifier.replaceAll('"','""') + '"';
const sqlite = new DatabaseSync(source,{readOnly:true});
const postgres = openPostgres(process.env.DATABASE_URL);
const manifest = {};
try {
  const validation = sqlite.prepare('PRAGMA integrity_check').get();
  if (validation.integrity_check!=='ok' || sqlite.prepare('PRAGMA foreign_key_check').all().length) {
    throw new Error('O snapshot SQLite contém inconsistências.');
  }
  const tables = sqlite.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all();
  postgres.exec('BEGIN IMMEDIATE');
  try {
    for (const {name} of tables) {
      const table = quote(name);
      const fields = sqlite.prepare('PRAGMA table_info('+table+')').all().map(row=>row.name);
      const columns = fields.map(quote).join(',');
      const rows = sqlite.prepare('SELECT '+columns+' FROM '+table).all();
      const count = postgres.prepare('SELECT count(*) AS count FROM '+table).get().count;
      if (count && !seeded.has(name)) throw new Error('Banco de destino já contém dados na tabela '+name+'.');
      // The source schema orders tables by dependency. Each statement inserts all
      // renewals together so a self-reference can resolve in either row order.
      const size = name==='contracts' ? Math.max(1,rows.length) : 200;
      for (let index=0;index<rows.length;index+=size) {
        const chunk=rows.slice(index,index+size);
        const placeholders=chunk.map(()=> '('+fields.map(()=>'?').join(',')+')').join(',');
        postgres.prepare(`INSERT INTO ${table} (${columns}) VALUES ${placeholders}${seeded.has(name)?' ON CONFLICT DO NOTHING':''}`)
          .run(...chunk.flatMap(row=>fields.map(field=>row[field])));
      }
      const verified = postgres.prepare('SELECT '+columns+' FROM '+table).all();
      const serialize = items => items.map(row=>JSON.stringify(fields.map(field=>row[field]))).sort();
      if (JSON.stringify(serialize(rows))!==JSON.stringify(serialize(verified))) {
        throw new Error('Conferência de conteúdo divergente na tabela '+name+'.');
      }
      manifest[name]=verified.length;
    }
    for (const table of ['users','customer_situation_changes']) {
      postgres.exec(`SELECT setval(pg_get_serial_sequence('${table}','id'),coalesce(max(id),1),count(*)>0) FROM "${table}"`);
    }
    postgres.exec('COMMIT');
  } catch (error) {
    postgres.exec('ROLLBACK');
    throw error;
  }
  console.log(JSON.stringify({verifiedRows:manifest},null,2));
} finally {
  sqlite.close();
  postgres.close();
}
