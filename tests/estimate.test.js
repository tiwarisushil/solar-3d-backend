// Saved estimates (Dashboard → Estimation), against an in-memory MongoDB.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Company, Estimate } from '../src/models/index.js';
import { estimateService as svc } from '../src/services/estimate.service.js';

let server;
let company;
const user = { name: 'Farah' };
const body = (over = {}) => ({
  client: { name: 'Ravi Kumar', phone: '99999' },
  date: '2026-11-04',
  withGst: true,
  lines: [
    { kind: 'service', name: 'Installation', qty: 1, rate: 12000, gstPercent: 18 },
    { kind: 'product', refId: 'abc', name: 'Cable', qty: 40, rate: 55, gstPercent: 12 },
  ],
  ...over,
});

before(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri());
});
after(async () => {
  await mongoose.disconnect();
  await server?.stop();
});
beforeEach(async () => {
  await mongoose.connection.db.dropDatabase();
  company = await Company.create({ name: 'Acme Solar' });
});

test('totals are worked out by the server, with and without GST', async () => {
  const e = await svc.create(company, user, body());
  assert.equal(e.subtotal, 14200);
  assert.equal(e.gstTotal, 2424); // 2160 + 264
  assert.equal(e.total, 16624);
  const plain = await svc.update(company, e.id, body({ withGst: false }));
  assert.equal(plain.gstTotal, 0);
  assert.equal(plain.total, 14200);
});

test('estimate pages search all clients by name or phone within the company', async () => {
  const first = await svc.create(company, user, body({ client: { name: 'Ravi Kumar', phone: '55501' } }));
  const second = await svc.create(company, user, body({ client: { name: 'Asha Rao', phone: '55502' } }));
  await svc.create(company, user, body({ client: { name: 'Other Buyer', phone: '98401' } }));
  const other = await Company.create({ name: 'Other Solar' });
  await svc.create(other, user, body({ client: { name: 'Other Branch', phone: '55503' } }));
  await Estimate.collection.updateMany({}, { $set: { createdAt: new Date(0) } });

  const page1 = await svc.list(company, { q: '555', page: 1, limit: 1 });
  const page2 = await svc.list(company, { q: '555', page: 2, limit: 1 });
  assert.deepEqual([page1.total, page2.total], [2, 2]);
  assert.deepEqual([page2.page, page2.limit], [2, 1]);
  assert.deepEqual([page1.items[0].id, page2.items[0].id], [second.id, first.id]);
  assert.equal(page2.items[0].toJSON().lines, undefined);
  assert.equal((await svc.list(company, { q: 'ravi', page: 1 })).total, 1);
});

test('combined groups survive a reload and replace member prices once', async () => {
  const input = body({
    productPricingMode: 'combined',
    lines: [
      ...body().lines.map((line, i) => ({ ...line, key: `line${i}` })),
      { key: 'extra', kind: 'custom', name: 'Spare cable', qty: 1, rate: 500, gstPercent: 12 },
    ],
    pricingGroups: [
      { id: 'group1', memberKeys: ['line0', 'line1'], price: 10000, gstPercent: 5 },
      { id: 'group2', memberKeys: ['line1', 'missing'], price: 900, gstPercent: 18 },
    ],
  });
  const e = await svc.create(company, user, input);
  const saved = (await svc.get(company, e.id)).toJSON();
  assert.equal(saved.productPricingMode, 'combined');
  assert.equal(saved.lines[0].key, 'line0');
  assert.equal(saved.pricingGroups[0].id, 'group1');
  assert.deepEqual(saved.pricingGroups[1].memberKeys, []);
  assert.equal(saved.subtotal, 10500);
  assert.equal(saved.total, 11060);
  assert.equal((await svc.list(company))[0].total, 11060);

  const withoutGst = await svc.update(company, e.id, { ...input, withGst: false });
  assert.equal(withoutGst.total, 10500);
  const separate = await svc.update(company, e.id, { ...input, productPricingMode: 'separate' });
  assert.equal(separate.total, 17184);
  assert.deepEqual([...separate.pricingGroups[0].memberKeys], ['line0', 'line1']);
});

test('a client name and an item are required; a hand-typed service is kept', async () => {
  await assert.rejects(svc.create(company, user, body({ client: { name: ' ' } })), /Client name/);
  await assert.rejects(svc.create(company, user, body({ lines: [] })), /at least one item/);
  const e = await svc.create(company, user, body({ lines: [{ kind: 'service', name: 'Roof cleaning', qty: 1, rate: 500 }] }));
  assert.equal(e.lines[0].name, 'Roof cleaning');
});

test('estimates are private to their company; the list leaves out the lines', async () => {
  const e = await svc.create(company, user, body());
  const other = await Company.create({ name: 'Other Co' });
  await assert.rejects(svc.get(other, e.id), /not found/i);
  assert.equal((await svc.list(other)).length, 0);
  const [row] = await svc.list(company, { q: 'ravi' });
  assert.equal(row.total, 16624);
  assert.ok(!row.lines?.length);
  await svc.remove(company, e.id);
  assert.equal((await svc.list(company)).length, 0);
});
