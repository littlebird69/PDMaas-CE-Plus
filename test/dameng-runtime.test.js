// Offline smoke test for the process boundary, with no real connection or credentials.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {runMetadata} = require('../src/lib/dameng');

async function test() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-runtime-'));
    try {
        const input = {host: 'localhost', port: '5236', user: 'mock', password: 'test-only-value'};
        await assert.rejects(runMetadata(dir, input), /未安装/);
        const pointer = path.join(dir, 'node.path');
        fs.writeFileSync(pointer, process.execPath);
        const mock = path.join(dir, 'node_modules', 'dmdb');
        fs.mkdirSync(mock, {recursive: true});
        fs.writeFileSync(path.join(mock, 'index.js'), `
            exports.getConnection = async options => {
                const crypto = require('node:crypto');
                for (const cipher of ['des-cfb', 'aes-256-cfb']) {
                    const {keyLength, ivLength} = crypto.getCipherInfo(cipher);
                    crypto.createCipheriv(cipher, Buffer.alloc(keyLength), Buffer.alloc(ivLength));
                }
                if (JSON.stringify([process.argv, process.env]).includes(options.password)) {
                    throw new Error('unexpected credential exposure');
                }
                if (options.user === 'error') throw new Error('mock: ' + options.password);
                return {execute: async () => ({rows: [['TEST', 2]]}), close: async () => {}};
            };
        `);
        assert.deepEqual(await runMetadata(dir, input), {result: [['TEST', 2]]});
        fs.writeFileSync(pointer, path.join(dir, 'removed-version', 'node'));
        assert.deepEqual(await runMetadata(dir, {...input, user: 'error'}), {error: 'mock: ***'});
        console.log('DM isolated crypto runtime and IPC passed');
    } finally {
        fs.rmSync(dir, {recursive: true, force: true});
    }
}
test().catch(e => {console.error(e); process.exitCode = 1;});
