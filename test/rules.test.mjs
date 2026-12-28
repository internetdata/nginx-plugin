// The module's own rules, in Node.js. What nginx makes of it is scripts/e2e.sh's.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import module from '../internetdata.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`fixtures/${name}.json`, import.meta.url), 'utf8'));
const paid = fixture('paid');
const free = fixture('free');
const settings = (variables) => module.readSettings({ internetdata_api_key: 'k', ...variables });
const judged = (variables, answer = paid) => {
    const read = settings(variables);
    assert.equal(read.problem, '');
    return module.judge(read, module.recordOf(answer)).join(' ');
};

test('each rule matches what it names, and nothing else', () => {
    const { country } = paid.location;
    assert.equal(judged({}), '');
    assert.equal(judged({ internetdata_block: 'VPN, hosting tor vpn' }), 'vpn hosting');
    assert.equal(judged({ internetdata_block_countries: `kp ${country.toLowerCase()}` }), 'country');
    assert.equal(judged({ internetdata_block_countries: 'KP' }), '');
    assert.equal(judged({ internetdata_allow_countries: 'US,CA' }), 'country');
    assert.equal(judged({ internetdata_allow_countries: country }), '');
    assert.equal(judged({ internetdata_block_asns: `as1 AS${paid.asn.asn}` }), 'asn');
    assert.equal(judged({ internetdata_block_companies: ` Example, Inc.;${paid.company.domain.toUpperCase()}` }), 'company');
    assert.equal(judged({ internetdata_block_companies: paid.company.name }), 'company');
    assert.equal(judged({ internetdata_block_companies: 'Example, Inc.' }), '');
});

test('a relay counts as no proxy and no hosting network, a vouched-for bot is never refused, and no country matches no list', () => {
    const relay = { ...paid, is_vpn: false, is_relay: true, is_hosting: true };
    assert.equal(judged({ internetdata_block: 'hosting' }, relay), '');
    assert.equal(judged({ internetdata_block: 'hosting relay' }, relay), 'relay');
    const proxies = 'pubproxy resproxy mobproxy dcproxy ispproxy';
    const pooled = { ...relay, is_pubproxy: true, is_resproxy: true, is_mobproxy: true, is_dcproxy: true, is_ispproxy: true };
    assert.equal(judged({ internetdata_block: proxies }, pooled), '');
    assert.equal(judged({ internetdata_block: `${proxies} relay` }, pooled), 'relay');
    assert.equal(judged({ internetdata_block: proxies }, { ...pooled, is_relay: false }), proxies);
    const everything = { internetdata_block: 'vpn hosting', internetdata_allow_countries: 'AQ' };
    assert.equal(judged(everything, { ...paid, bot: { verified: true } }), '');
    assert.equal(judged(everything, { ...paid, bot: { verified: false } }), 'vpn hosting country');
    assert.equal(judged({ internetdata_allow_countries: 'AQ' }, { ...paid, location: {} }), '');
});

test('a field the plan leaves out is absent, never false', () => {
    const found = module.recordOf(free);
    assert.deepEqual(Object.keys(found.flags).sort(), ['relay', 'tor']);
    assert.equal(found.company, undefined);
    assert.equal(judged({ internetdata_block: 'vpn', internetdata_block_companies: paid.company.domain }, free), '');
    for (const answer of [{}, { ip: '8.8.8.8' }, { ip: '8.8.8.8', location: null }, []]) {
        assert.throws(() => module.recordOf(answer));
    }
});

test('a wrong setting is named', () => {
    const wrong = {
        'internetdata_api_key is not set': { internetdata_api_key: ' ' },
        'internetdata_api_key holds a character no key has': { internetdata_api_key: '\u201ck\u201d' },
        'proxies is none of vpn, tor': { internetdata_block: 'tor proxies' },
        'UK is not a two-letter country code: Britain\'s is GB': { internetdata_allow_countries: 'uk' },
        'CUBA is not a two-letter country code': { internetdata_block_countries: 'Cuba' },
        'are both set: set one of them': { internetdata_block_countries: 'CU', internetdata_allow_countries: 'US' },
        'and 0 is not an AS number': { internetdata_block_asns: 'AS0' },
        'and 4294967296 is not an AS number': { internetdata_block_asns: '4294967296' },
        'and office is not an address or a range': { internetdata_allow_ips: '10.0.0.1 office' },
        'internetdata_action is "deny", not block or log': { internetdata_action: 'deny' },
        'internetdata_cache_ttl is "1h", not a whole number': { internetdata_cache_ttl: '1h' },
        'internetdata_cache_ttl is "86401", not a whole number of seconds up to 86400': { internetdata_cache_ttl: '86401' },
        'internetdata_fail_closed is "true", not on or off': { internetdata_fail_closed: 'true' },
        'internetdata_forward is "no", not on or off': { internetdata_forward: 'no' },
    };
    for (const [message, variables] of Object.entries(wrong)) {
        assert.ok(settings(variables).problem.includes(message), `${message}: ${settings(variables).problem}`);
    }
    assert.ok(!settings({ internetdata_api_key: 'secret\u200b' }).problem.includes('secret'), 'a key is never logged');
});

test('addresses and ranges, in every spelling', () => {
    const inside = (address, range) => module.inRanges(module.parseAddress(address), [module.parseRange(range)]);
    for (const [address, range, expected] of [
        ['203.0.113.7', '203.0.113.7', true], ['203.0.113.7', '203.0.113.0/29', true], ['203.0.113.8', '203.0.113.0/29', false],
        ['10.0.0.1', '0.0.0.0/0', true], ['2001:db8::1', '0.0.0.0/0', false], ['2001:db8:0:1::', '2001:db8::/48', true],
        ['2001:DB8:1::', '2001:db8::/48', false], ['2001:db8::ffff', '2001:db8::fff0/124', true], ['::ffff:10.1.2.3', '10.0.0.0/8', true],
        ['10.1.2.3', '::ffff:10.0.0.0/104', true], ['fe80::1%eth0', 'fe80::/10', true], ['64:ff9b::8.8.8.8', '64:ff9b::808:808', true],
    ]) {
        assert.equal(inside(address, range), expected, `${address} in ${range}`);
    }
    for (const wrong of ['', '1.2.3', '1.2.3.256', '01.2.3.4', '1.2.3.4/33', '1.2.3.4/', ':::', '1::2::3', '1:2:3:4:5:6:7', '::g', 'unix:', '::/129', '1/2/3']) {
        assert.equal(module.parseRange(wrong), undefined, wrong);
    }
});

test('no private or reserved address is looked up', () => {
    const isPublic = (address) => module.isPublic(module.parseAddress(address));
    for (const address of ['10.0.0.1', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1', '192.168.1.1', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fd00::1', 'ff02::1', '2001:db8::1', '::ffff:10.0.0.1']) {
        assert.equal(isPublic(address), false, address);
    }
    for (const address of ['8.8.8.8', '100.128.0.1', '172.32.0.1', '223.255.255.255', '2001:4860:4860::8888', '2a03:1b20::1', '::ffff:8.8.8.8']) {
        assert.equal(isPublic(address), true, address);
    }
});

test('a refusal names what was found, and what to do about it', () => {
    const cases = {
        vpn: 'This site doesn\'t accept connections through a VPN. Turn it off and reload the page.',
        'vpn,tor,resproxy,dcproxy': 'This site doesn\'t accept connections through a VPN, through Tor or through a proxy. Turn it off and reload the page.',
        hosting: 'This site doesn\'t accept connections from a hosting or cloud network.',
        country: 'This site isn\'t available in your country.',
        'country,asn': 'This site doesn\'t accept connections from the network you\'re on.',
        unavailable: 'This site couldn\'t check your connection just now. Try again in a minute.',
    };
    for (const [signals, message] of Object.entries(cases)) {
        assert.equal(module.reason(signals.split(',')), message);
    }
});

test('your own sentence is for people your rules refuse, not for one nobody could look up', () => {
    const read = (matched) => {
        let body = '';
        module.refusal({
            headersIn: { Accept: 'text/html' }, headersOut: {}, remoteAddress: '203.0.113.7',
            variables: { internetdata_matched: matched, internetdata_block_message: 'Turn your VPN off.' },
            return: (_, text) => { body = text; },
        });
        return body;
    };
    assert.match(read('vpn'), /<p>Turn your VPN off\.<\/p>/);
    assert.match(read('unavailable'), /Try again in a minute/);
    assert.doesNotMatch(read('unavailable'), /VPN/);
});
