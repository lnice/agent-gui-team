import { DatabaseSync } from 'node:sqlite'
const db = new DatabaseSync('C:\\Users\\99342\\.dsh\\bot\\coordination.sqlite', { readOnly: true })
const tables = db.prepare("select name from sqlite_master where type='table'").all()
console.log(tables.map(t => t.name).join(', '))
