// Staff can now be added with a phone number and no email. The old unique index on users.email counted every account
// without an email as the same value, so the second such account would be refused: it is replaced by one that is
// unique only among the accounts that have an email. Runs at every start; does nothing once the new index is there.
import { User } from '../models/index.js';
import { logger } from '../utils/logger.js';

const PARTIAL = { email: { $type: 'string' } };

export async function relaxUserEmailIndex() {
  const c = User.collection;
  try {
    const indexes = await c.indexes().catch(() => []);
    const old = indexes.find((i) => JSON.stringify(i.key) === JSON.stringify({ email: 1 }) && !i.partialFilterExpression);
    if (old) {
      await c.dropIndex(old.name);
      logger.info('Dropped the old users.email index', { name: old.name });
    }
    await c.createIndex({ email: 1 }, { unique: true, partialFilterExpression: PARTIAL });
  } catch (e) {
    logger.warn(`Could not update the users.email index: ${e.message}`);
  }
}
