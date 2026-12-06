const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function terminal({ signIn } = {}) {
  const output = [], calls = [], prompts = [];
  let keydown;
  const input = {
    value: '', type: 'text', autocomplete: 'off', focus() {},
    addEventListener(type, handler) { if (type === 'keydown') keydown = handler; }
  };
  const context = vm.createContext({
    input, pendingAction: null, cmdHistory: [], historyIndex: -1,
    currentUser: null, ADMIN_UID: 'admin',
    document: { addEventListener() {}, getElementById: () => ({ addEventListener() {} }) },
    print: (text, kind) => output.push([text, kind]),
    updatePrompt: name => prompts.push(name),
    _auth: {
      async signInWithEmailAndPassword(email, password) {
        calls.push([email, password]);
        if (signIn) return signIn(email, password);
        return { user: { uid: 'alice', displayName: 'Alice' } };
      }
    }
  });
  for (const file of ['auth', 'terminal']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, `../../js/${file}.js`), 'utf8'), context);
  }
  return {
    input, output, calls, prompts,
    get history() { return context.cmdHistory; },
    get pending() { return context.pendingAction; },
    async key(key, extra = {}) {
      keydown({ key, preventDefault() {}, ...extra });
      await new Promise(resolve => setImmediate(resolve));
    },
    async submit(value) { input.value = value; await this.key('Enter'); }
  };
}

test('login prompts for a masked password and preserves the exact password', async () => {
  const app = terminal();
  await app.submit('login alice@example.com');
  assert.equal(app.input.type, 'password');
  assert.equal(app.input.autocomplete, 'current-password');
  assert.equal(app.calls.length, 0);
  assert.match(app.output.at(-1)[0], /enter your password/);
  await app.submit('  s p@ss密码  ');
  assert.deepEqual(app.calls, [['alice@example.com', '  s p@ss密码  ']]);
  assert.deepEqual([...app.history], ['login alice@example.com']);
  assert.ok(app.output.every(([text]) => !text.includes('s p@ss密码')));
  assert.equal(app.input.value, '');
  assert.equal(app.input.type, 'text');
  assert.equal(app.input.autocomplete, 'off');
  assert.equal(app.pending, null);
  assert.deepEqual(app.prompts, ['Alice']);
});

test('history navigation leaves the password untouched and works again after login', async () => {
  const app = terminal();
  await app.submit('login alice@example.com');
  app.input.value = 'secret';
  await app.key('ArrowUp');
  await app.key('ArrowDown');
  assert.equal(app.input.value, 'secret');
  await app.key('Enter');
  await app.key('ArrowUp');
  assert.equal(app.input.value, 'login alice@example.com');
});

test('empty Enter, Escape and Ctrl+C cancel and restore normal command input', async () => {
  for (const key of ['Enter', 'Escape', 'c']) {
    const app = terminal();
    await app.submit('login alice@example.com');
    app.input.value = key === 'Enter' ? '' : 'discard me';
    await app.key(key, { ctrlKey: key === 'c' });
    assert.equal(app.calls.length, 0);
    assert.equal(app.pending, null);
    assert.equal(app.input.value, '');
    assert.equal(app.input.type, 'text');
    assert.equal(app.input.autocomplete, 'off');
    assert.match(app.output.at(-1)[0], /Login cancelled/);
    await app.submit('login bob@example.com');
    assert.equal(app.input.type, 'password');
  }
});

test('authentication failures restore input and allow another login', async () => {
  const app = terminal({ signIn: async () => { throw { code: 'auth/wrong-password' }; } });
  await app.submit('login alice@example.com');
  await app.submit('wrong secret');
  assert.equal(app.input.type, 'text');
  assert.equal(app.pending, null);
  assert.match(app.output.at(-1)[0], /Incorrect email or password/);
  await app.submit('login alice@example.com');
  assert.equal(app.input.type, 'password');
});

test('missing email and the old inline-password syntax show usage without leaking passwords', async () => {
  const app = terminal();
  await app.submit('login');
  assert.equal(app.pending, null);
  await app.submit('login alice@example.com never-record-this');
  assert.equal(app.pending, null);
  assert.equal(app.calls.length, 0);
  assert.equal(app.input.type, 'text');
  assert.match(app.output.at(-1)[0], /Usage: login <email>/);
  assert.ok(app.output.every(([text]) => !text.includes('never-record-this')));
  assert.ok(app.history.every(text => !text.includes('never-record-this')));
});

test('Enter during IME composition does not submit the password', async () => {
  const app = terminal();
  await app.submit('login alice@example.com');
  app.input.value = '密码';
  await app.key('Enter', { isComposing: true });
  assert.equal(app.calls.length, 0);
  assert.equal(app.input.value, '密码');
  assert.equal(app.input.type, 'password');
});
