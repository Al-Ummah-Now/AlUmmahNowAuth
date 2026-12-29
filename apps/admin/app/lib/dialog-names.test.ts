import { describe, expect, it } from 'vitest';
import { accountEventsCopy } from './account-events-copy';
import { adminCopy } from './admin-copy';
import { confirmCopy } from './confirm-copy';
import { deletionCopy } from './deletion-copy';
import { pagesCopy } from './pages-copy';

const on = (text: string) => `\u2068${text}\u2069`;
const NAME = 'Accounts admin';
const EMAIL = 'amina@example.com';
const ID = '1448ed27-39a6';

const confirm = confirmCopy('ar');
const deletion = deletionCopy('ar');

/** Every Arabic dialog sentence with a name, an id or an email in it, and what was put in. */
const SENTENCES: Record<string, [string, string[]]> = {
  'delete an account': [confirm.deletesAccount(EMAIL), [EMAIL]],
  'end a session': [confirm.endSession.body(EMAIL), [EMAIL]],
  'rotate a secret': [confirm.rotateSecret.body(NAME, ID), [NAME, ID]],
  'remove a file': [confirm.removeFile.body('logo.svg'), ['logo.svg']],
  "remove a person's role": [confirm.removeRole.body(EMAIL, 'Editor'), [EMAIL, 'Editor']],
  delete: [deletion.deleteBody('client', NAME), [NAME]],
  restore: [deletion.restoreBody(EMAIL, 'user'), [EMAIL]],
  'restore a tenant': [deletion.restoreBody('Tenant A', 'tenant'), ['Tenant A']],
  'delete permanently': [deletion.purgeBody(EMAIL), [EMAIL]],
  'type to confirm': [deletion.purgeTypeLabel(EMAIL), [EMAIL]],
  'remove a permission': [adminCopy('ar').role.removePermissionBody('content:moderate'), ['content:moderate']],
  'remove a role from a person': [adminCopy('ar').role.removeUserBody('Editor', EMAIL), ['Editor', EMAIL]],
  'duplicate a theme': [adminCopy('ar').themes.duplicateTitle('Classic'), ['Classic']],
  "a person's roles": [pagesCopy('ar').roleManager.title('Omar Saleh'), ['Omar Saleh']],
  'remove a passkey': [pagesCopy('ar').passkeys.removeBody('Laptop'), ['Laptop']],
  'edit a client': [pagesCopy('ar').clients.editTitle(NAME), [NAME]],
  'send an event again': [accountEventsCopy('ar').confirmBody('account-purged', 'API Videos'), ['account-purged', 'API Videos']],
};

describe('names, ids and emails in the Arabic dialogs keep their own direction', () => {
  it.each(Object.entries(SENTENCES))('%s', (_what, [sentence, inserted]) => {
    for (const text of inserted) expect(sentence).toContain(on(text));
  });
});
