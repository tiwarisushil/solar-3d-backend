// The staff sidebar's numbers: only the areas the staff member may view, counted as their lists show them — their own
// leads unless they may view all, their own open tasks and AMC visits.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { normalizePermissions } from '../src/constants/permissions.js';

const { Batch, Category, Client, Company, Loan, Product, Project, Supplier, Ticket, User } = await import('../src/models/index.js');
const { leadModels } = await import('../src/integrations/leads.js');
const { staffCounts } = await import('../src/services/dashboard.service.js');
const { listAgents } = await import('../src/services/agent.service.js');
const { supplierService } = await import('../src/services/supplier.service.js');

let server;
let company;
const me = new mongoose.Types.ObjectId();
const someoneElse = new mongoose.Types.ObjectId();
const staff = (...permissions) => ({ _id: me, role: 'agent', company: company._id, effectivePermissions: normalizePermissions(permissions) });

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
  const client = await Client.create({ company: company._id, name: 'Ravi' });
  await Client.create({ company: company._id, name: 'Sita' });
  const lead = (assignedTo) => ({ company: company._id, fullName: 'Lead', phone: '9876543210', assignedTo });
  await leadModels.manual.create([lead(me), lead(me), lead(someoneElse), lead(null)]);
  const design = new mongoose.Types.ObjectId();
  await Loan.create({ company: company._id, design, client: client._id, steps: [] });
  await Project.create({
    company: company._id,
    design,
    client: client._id,
    status: 'active',
    steps: [{ name: 'Survey', assignee: me, status: 'done' }, { name: 'Wiring', assignee: me, status: 'pending' }],
    amcVisits: [
      { name: 'AMC1', assignee: me, workflowStatus: 'assigned' },
      { name: 'AMC2', assignee: me, workflowStatus: 'completed', status: 'completed' },
      { name: 'AMC3', assignee: someoneElse, workflowStatus: 'assigned' },
    ],
  });
});

test('only the areas they may view are counted; their own tasks and visits always are', async () => {
  const counts = await staffCounts(staff('clients:view', 'loans:view', 'expenses:view'), company);
  assert.deepEqual(Object.keys(counts).sort(), ['amc', 'clients', 'expenses', 'loans', 'myTasks']);
  assert.equal(counts.expenses, 0); // no booked proposal, expense or budget yet
  assert.equal(counts.clients, 2);
  assert.equal(counts.loans, 1);
  assert.equal(counts.myTasks, 1); // one installation with a step of theirs to do
  assert.equal(counts.amc, 1); // AMC1: open and theirs
  assert.deepEqual(Object.keys(await staffCounts(staff(), company)).sort(), ['amc', 'myTasks']);
});

test('staff pages retain workload totals for the entire branch', async () => {
  await User.create([
    { _id: me, name: 'Ravi', role: 'agent', company: company._id, email: 'ravi@example.test', passwordHash: 'test' },
    { _id: someoneElse, name: 'Sita', role: 'agent', company: company._id, email: 'sita@example.test', passwordHash: 'test' },
  ]);
  const first = await listAgents(company, { page: 1, limit: 1 });
  const second = await listAgents(company, { page: 2, limit: 1 });
  assert.equal(first.total, 2);
  assert.equal(second.items.length, 1);
  assert.notEqual(first.items[0].id, second.items[0].id);
  assert.equal(first.stats.open, 1);
  assert.deepEqual(first.stats, second.stats);
  assert.equal((await listAgents(company)).length, 2);
});

test('supplier and purchase pages keep the matching totals and preserve unpaged lists', async () => {
  const category = await Category.create({ company: company._id, name: 'Panels' });
  const north = await Supplier.create({ company: company._id, name: 'North', categories: [category._id] });
  const south = await Supplier.create({ company: company._id, name: 'South', categories: [category._id] });
  await Supplier.create({ company: company._id, name: 'Other' });
  const product = await Product.create({ company: company._id, category: category._id, name: 'Panel' });
  await Batch.create([
    { supplier: south._id, receivedDate: new Date('2026-01-01'), qtyReceived: 2 },
    { supplier: south._id, receivedDate: new Date('2026-01-02'), qtyReceived: 3 },
    { supplier: north._id, qtyReceived: 4 },
  ].map((batch) => ({
    ...batch, company: company._id, product: product._id, qtyRemaining: batch.qtyReceived,
    basePrice: 80, wholesalePrice: 90, retailPrice: 100,
  })));
  const suppliers = await supplierService.list(company, { category: category.id, page: 2, limit: 1 });
  assert.equal(suppliers.total, 2);
  assert.deepEqual(suppliers.items.map((r) => r.id), [south.id]);
  const purchases = await supplierService.purchases(company, south.id, { page: 2, limit: 1 });
  assert.equal(purchases.total, 2);
  assert.deepEqual(purchases.items.map((r) => [r.productName, r.qtyReceived]), [['Panel', 2]]);
  assert.equal((await supplierService.purchases(company, south.id)).length, 2);
});

test('suppliers are counted for staff who see Inventory (where the Suppliers page is)', async () => {
  await Supplier.create([{ company: company._id, name: 'Sunrise' }, { company: company._id, name: 'Deccan' }]);
  assert.equal((await staffCounts(staff('inventory:view'), company)).suppliers, 2);
  assert.equal((await staffCounts(staff('finances:view'), company)).suppliers, undefined);
});

test('platform support: the company’s open and in-progress tickets, for staff who may view them', async () => {
  const ticket = (status, companyId = company._id) => ({ company: companyId, subject: 'Help', category: 'technical', status, createdBy: me, ref: `TKT-${Math.random().toString(36).slice(2, 8)}` });
  await Ticket.collection.insertMany([ticket('open'), ticket('in_progress'), ticket('resolved'), ticket('closed'), ticket('open', new mongoose.Types.ObjectId())]);
  assert.equal((await staffCounts(staff('support:view'), company)).support, 2);
  assert.equal((await staffCounts(staff('clients:view'), company)).support, undefined);
});

test('leads: their own unless they may view all', async () => {
  const own = await staffCounts(staff('leads:view'), company);
  assert.equal(own.manualLeads, 2);
  assert.equal(own.leads, 2);
  const all = await staffCounts(staff('leads:view_all'), company);
  assert.equal(all.manualLeads, 4);
  assert.equal(all.leads, 4);
});
