// Local review queue only. This module never writes listings or seller accounts.
import {DatabaseSync} from "node:sqlite";
import {sellerPhone} from "../lib/seller-phone.ts";
import {productKey} from "../lib/wa.ts";
export function reviewQueue() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE registrations(phone TEXT PRIMARY KEY, draft TEXT NOT NULL);
           CREATE TABLE candidates(key TEXT PRIMARY KEY, kind TEXT NOT NULL, draft TEXT NOT NULL);`);
  return {
    stage(d) {
      const phone = sellerPhone(d.info.contact);
      if (!phone || phone !== d.info.contact || d.status !== "approved" ||
          !d.info.name.trim() || !d.refs.length ||
          !["sale","purchase requirement"].includes(d.info.intent))
        return "incomplete";
      const existing = Boolean(d.matchedSellerId);
      if (!existing && d.registration?.phone !== phone) return "unmatched";
      const kind=d.info.intent==="sale"?"listing":"requirement";
      db.exec("BEGIN");
      try {
        const added=db.prepare("INSERT OR IGNORE INTO candidates VALUES (?,?,?)")
          .run(productKey(d.info),kind,JSON.stringify(d)).changes;
        if (added && !existing)
          db.prepare("INSERT OR IGNORE INTO registrations VALUES (?,?)").run(phone,JSON.stringify(d.registration));
        db.exec("COMMIT");
        return added ? kind : "duplicate";
      } catch (e) {db.exec("ROLLBACK");throw e;}
    },
    snapshot:()=>({
      sellers:db.prepare("SELECT draft FROM registrations").all().map(r=>JSON.parse(r.draft)),
      products:db.prepare("SELECT draft FROM candidates ORDER BY rowid").all().map(r=>JSON.parse(r.draft))
    }),
    close:()=>db.close()
  };
}
