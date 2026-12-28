// InternetData for nginx: it looks each visitor up before their request reaches your app, sets what is known of them as
// nginx variables, and can refuse them by country, network, company and privacy signals.
//
// This is njs, the JavaScript inside nginx. The releases Debian and Ubuntu package have no destructuring, spread,
// classes, for...of, optional chaining, BigInt or await in a call's arguments, so nothing here uses them.

const USER_AGENT = 'internetdata-nginx/1.0.3';
const SIGNALS = ['vpn', 'tor', 'pubproxy', 'resproxy', 'mobproxy', 'dcproxy', 'ispproxy', 'hosting', 'relay', 'smtp'];
const PROXIES = ['pubproxy', 'resproxy', 'mobproxy', 'dcproxy', 'ispproxy'];

// Every country InternetData answers with: ISO 3166-1's two-letter codes, and XK for Kosovo.
const COUNTRIES = [
    'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW',
    'BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI',
    'FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN',
    'IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME',
    'MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF',
    'PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV',
    'SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK',
    'YE YT ZA ZM ZW',
].join(' ').split(' ');

// A day, which is as long as internetdata.conf's zone keeps anything.
const MAX_TTL = 86400;
// A failed lookup is remembered this long, so an outage costs an address one wait and not one for every request.
const FAILURE_MS = 10 * 1000;
// Three failures in a row, whoever they were for, and lookups rest this long, so an outage holds up a few visitors.
const REST_AFTER = 3;
const REST_MS = 30 * 1000;
// How long a request waits on another's lookup, and how often it looks.
const WAIT_MS = 5000;
const POLL_MS = 15;
// A lookup out for longer may be one whose visitor went away, so the next in line asks again.
const STALE_MS = 1000;
// The least an answer is kept, so that requests arriving together share it whatever the setting.
const SHARED_MS = 1000;

/**
 * For js_access, in njs 0.9.9 and later. A refused visitor gets the page at once, and anyone else goes on.
 */
async function access(r) {
    if (await check(r)) {
        refuse(r);
        return;
    }
    // Not a grant: under "satisfy any" one would let a visitor past the password that location asks for.
    r.decline();
}

/**
 * For auth_request, in any njs from 0.8.0, from an internal location. nginx answers its 403 with `refusal`.
 */
async function auth(r) {
    const refused = await check(r);
    r.return(refused ? 403 : 204);
}

/**
 * The page behind auth_request's 403, for error_page. A 403 that isn't ours, such as a deny rule's, gets a plain one.
 */
function refusal(r) {
    const matched = text(r.variables.internetdata_matched);
    // In log mode a match refuses no one.
    if (matched !== '' && readSettings(r.variables).action === 'block') {
        refuse(r);
        return;
    }
    r.headersOut['Content-Type'] = 'text/plain';
    r.return(403, '403 Forbidden\n');
}

/** Looks the visitor up, sets the variables, and answers whether to refuse them. */
async function check(r) {
    const settings = readSettings(r.variables);
    if (settings.problem) {
        say(r, settings.problem + ', so no one is looked up', 60 * 60 * 1000);
        tell(r, 'error', 'settings');
        return false;
    }
    // nginx's own realip module puts the visitor's address here when a proxy it trusts is in front.
    const address = parseAddress(r.remoteAddress);
    if (address === undefined || !isPublic(address) || inRanges(address, settings.allowIps)) {
        return false;
    }
    // A listener for both writes an IPv4 visitor as an IPv6 address.
    const ip = address.length === 4 ? address.join('.') : r.remoteAddress;
    const found = await lookUp(r, settings, ip);
    if (found.error) {
        say(r, 'a lookup failed (' + found.error + '): ' + found.message, 60 * 1000);
        tell(r, 'error', found.error);
        if (settings.failClosed) {
            tell(r, 'matched', 'unavailable');
        }
        return settings.failClosed && settings.action === 'block';
    }
    if (settings.forward) {
        tellAll(r, found);
    }
    warnOfGaps(r, settings, found);
    const matched = judge(settings, found);
    tell(r, 'matched', matched.join(','));
    return matched.length > 0 && settings.action === 'block';
}

// ---- Settings

/** The settings, each a variable your config declares with js_var, set or map, or what is wrong with them. */
function readSettings(v) {
    const settings = {
        apiKey: text(v.internetdata_api_key),
        baseUrl: text(v.internetdata_base_url) || 'https://api.internetdata.io',
        block: listOf(v.internetdata_block).map((entry) => entry.toLowerCase()),
        blockCountries: listOf(v.internetdata_block_countries).map((entry) => entry.toUpperCase()),
        allowCountries: listOf(v.internetdata_allow_countries).map((entry) => entry.toUpperCase()),
        blockAsns: listOf(v.internetdata_block_asns).map((entry) => entry.replace(/^as/i, '')),
        // A company's name can have a comma and spaces in it.
        blockCompanies: text(v.internetdata_block_companies).split(';').map((entry) => entry.trim().toLowerCase())
            .filter((entry) => entry !== ''),
        allowIps: [],
        action: text(v.internetdata_action).toLowerCase() || 'block',
        failClosed: text(v.internetdata_fail_closed).toLowerCase() || 'off',
        forward: text(v.internetdata_forward).toLowerCase() || 'on',
        cacheTtl: numberOf(v.internetdata_cache_ttl, 3600),
        problem: '',
    };
    const wrong = (name, value, why) => {
        settings.problem = settings.problem || '$internetdata_' + name + ' is "' + value + '", ' + why;
    };
    if (settings.apiKey === '') {
        settings.problem = '$internetdata_api_key is not set';
    } else if (!/^[!-~]+$/.test(settings.apiKey)) {
        // A key copied out of a document can bring a curly quote or an invisible space along. Never log the key.
        settings.problem = '$internetdata_api_key holds a character no key has: copy it again from the console';
    }
    settings.block.forEach((entry) => {
        if (!SIGNALS.includes(entry)) {
            wrong('block', v.internetdata_block, 'and ' + entry + ' is none of ' + SIGNALS.join(', '));
        }
    });
    const countries = (name, codes) => codes.forEach((code) => {
        if (!COUNTRIES.includes(code)) {
            wrong(name, codes.join(' '), 'and ' + code + ' is not a two-letter country code'
                + (code === 'UK' ? ': Britain\'s is GB' : ''));
        }
    });
    countries('block_countries', settings.blockCountries);
    countries('allow_countries', settings.allowCountries);
    if (settings.blockCountries.length > 0 && settings.allowCountries.length > 0) {
        settings.problem = settings.problem
            || '$internetdata_block_countries and $internetdata_allow_countries are both set: set one of them';
    }
    settings.blockAsns.forEach((entry) => {
        if (!/^[1-9]\d{0,9}$/.test(entry) || Number(entry) > 4294967295) {
            wrong('block_asns', v.internetdata_block_asns, 'and ' + entry + ' is not an AS number like AS9009');
        }
    });
    listOf(v.internetdata_allow_ips).forEach((entry) => {
        const range = parseRange(entry);
        if (range === undefined) {
            wrong('allow_ips', v.internetdata_allow_ips, 'and ' + entry + ' is not an address or a range');
        }
        settings.allowIps.push(range);
    });
    if (settings.action !== 'block' && settings.action !== 'log') {
        wrong('action', settings.action, 'not block or log');
    }
    if (!(settings.cacheTtl <= MAX_TTL)) {
        wrong('cache_ttl', v.internetdata_cache_ttl, 'not a whole number of seconds up to ' + MAX_TTL);
    }
    settings.failClosed = isOn(wrong, 'fail_closed', settings.failClosed);
    settings.forward = isOn(wrong, 'forward', settings.forward);
    return settings;
}

function isOn(wrong, name, value) {
    if (value !== 'on' && value !== 'off') {
        wrong(name, value, 'not on or off');
    }
    return value === 'on';
}

function text(value) {
    return value === undefined || value === null ? '' : String(value).trim();
}

function listOf(value) {
    return text(value).split(/[\s,]+/).filter((entry) => entry !== '');
}

function numberOf(value, otherwise) {
    const written = text(value);
    return written === '' ? otherwise : (/^\d{1,9}$/.test(written) ? Number(written) : NaN);
}

// ---- Rules

// Many of iCloud Private Relay's own addresses are on hosting networks or seen in proxy pools too, so neither counts
// against one: the relay signal alone says what becomes of its people.
const NOT_FOR_RELAYS = ['hosting', 'pubproxy', 'resproxy', 'mobproxy', 'dcproxy', 'ispproxy'];

/**
 * What a visitor matches: a signal $internetdata_block names, or country, asn or company. A bot whose operator vouches
 * for its address is never refused for where it comes from: search engines crawl from hosting networks, and from one
 * country.
 */
function judge(settings, found) {
    if (found.verifiedBot) {
        return [];
    }
    const matched = settings.block.filter((signal, i) => found.flags[signal] === true
        && settings.block.indexOf(signal) === i && !(found.flags.relay === true && NOT_FOR_RELAYS.includes(signal)));
    // A visitor whose country is unknown matches neither list.
    if (found.country !== '' && (settings.blockCountries.includes(found.country)
        || (settings.allowCountries.length > 0 && !settings.allowCountries.includes(found.country)))) {
        matched.push('country');
    }
    if (found.asn > 0 && settings.blockAsns.includes(String(found.asn))) {
        matched.push('asn');
    }
    if (found.company && (settings.blockCompanies.includes(found.company.domain.toLowerCase())
        || settings.blockCompanies.includes(found.company.name.toLowerCase()))) {
        matched.push('company');
    }
    return matched;
}

/**
 * Says which rules the key's answers can't decide, since nothing else shows that they never match, and which can catch
 * a search engine where no answer says who is one.
 */
function warnOfGaps(r, settings, found) {
    const gap = (what) => {
        say(r, what + ', which your plan\'s answers don\'t include, so it never matches', 60 * 60 * 1000);
    };
    settings.block.forEach((signal) => {
        if (found.flags[signal] === undefined) {
            gap('$internetdata_block names ' + signal);
        }
    });
    if (settings.blockCompanies.length > 0 && !found.company) {
        gap('$internetdata_block_companies is a rule on the company');
    }
    if (!found.bots && (settings.block.includes('hosting') || settings.allowCountries.length > 0)) {
        say(r, 'your plan\'s answers don\'t say which crawlers are genuine, so $internetdata_block\'s hosting and '
            + '$internetdata_allow_countries can refuse a search engine: name its ranges in $internetdata_allow_ips',
        60 * 60 * 1000);
    }
}

// ---- The variables

function tellAll(r, found) {
    const flag = (signals) => {
        const known = signals.filter((signal) => found.flags[signal] !== undefined);
        return known.length === 0 ? '' : (known.some((signal) => found.flags[signal]) ? '1' : '0');
    };
    tell(r, 'country', found.country);
    tell(r, 'city', found.city);
    tell(r, 'asn', found.asn > 0 ? String(found.asn) : '');
    tell(r, 'as_name', found.asName);
    tell(r, 'network_type', found.networkType);
    tell(r, 'company', found.company ? found.company.name : '');
    tell(r, 'company_domain', found.company ? found.company.domain : '');
    tell(r, 'company_type', found.company ? found.company.type : '');
    tell(r, 'vpn', flag(['vpn']));
    tell(r, 'vpn_provider', found.vpnProvider);
    tell(r, 'proxy', flag(PROXIES));
    tell(r, 'tor', flag(['tor']));
    tell(r, 'relay', flag(['relay']));
    tell(r, 'hosting', flag(['hosting']));
}

function tell(r, name, value) {
    // A control character in a name would break the header that carries it.
    r.variables['internetdata_' + name] = value.replace(/[\x00-\x1f\x7f]/g, ' ');
}

// ---- Lookups

/**
 * What the API says of an address, or `{ error, message }`. The answer is shared by every worker, and requests from one
 * address that arrive together wait for one lookup.
 */
async function lookUp(r, settings, ip) {
    const dict = ngx.shared.internetdata;
    // Two sites of one nginx can have keys whose plans answer differently.
    const site = ':' + hashOf(settings.apiKey + ' ' + settings.baseUrl);
    const key = 'ip:' + ip + site;
    const lock = 'lock:' + ip + site;
    // Read once: nginx can answer each read of it with another.
    const id = r.variables.request_id;
    const deadline = Date.now() + WAIT_MS;
    for (;;) {
        const have = kept(dict, key) || kept(dict, 'rest' + site);
        if (have !== undefined) {
            return have;
        }
        if (take(dict, lock, id)) {
            break;
        }
        if (Date.now() > deadline) {
            return { error: 'network', message: 'the lookup it waited for took too long' };
        }
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    // Another may have asked and been answered between the two reads.
    let found = kept(dict, key);
    if (found === undefined) {
        found = await ask(settings, ip);
        // Out for long, it was taken over by the next in line, who may have been answered since.
        const other = found.error ? kept(dict, key) : undefined;
        if (other !== undefined && !other.error) {
            found = other;
        }
        const ms = settings.cacheTtl * 1000;
        keep(dict, key, found, Math.max(SHARED_MS, found.error ? Math.min(FAILURE_MS, ms) : ms));
        // Those who took turns at one address count as the one failure of whoever is last.
        if (!found.error || holds(dict, lock, id)) {
            rest(dict, site, found);
        }
    }
    if (holds(dict, lock, id)) {
        dict.delete(lock);
    }
    return found;
}

// Whether this request is the one to look the address up. A lock holds who took it, and when.
function take(dict, lock, id) {
    const mine = id + ' ' + Date.now();
    if (dict.add(lock, mine)) {
        return true;
    }
    const held = text(dict.get(lock));
    if (held === '' || Date.now() - Number(held.split(' ')[1]) < STALE_MS) {
        return false;
    }
    // Of those who see one gone stale, only the first gets it.
    if (!dict.add('stale:' + held, '1')) {
        return false;
    }
    dict.set(lock, mine);
    return true;
}

function holds(dict, lock, id) {
    return text(dict.get(lock)).split(' ')[0] === id;
}

// Tells keys apart without keeping one: FNV-1a.
function hashOf(value) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < value.length; i++) {
        hash ^= value.charCodeAt(i);
        hash = (hash + (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24)) >>> 0;
    }
    return hash.toString(16);
}

// Each entry says how long it holds, since the releases Debian and Ubuntu package time a whole zone alone.
function kept(dict, key) {
    const entry = dict.get(key);
    if (entry === undefined) {
        return undefined;
    }
    const parsed = JSON.parse(entry);
    return Date.now() < parsed.until ? parsed.found : undefined;
}

function keep(dict, key, found, ms) {
    dict.set(key, JSON.stringify({ until: Date.now() + ms, found: found }));
}

function rest(dict, site, found) {
    const count = 'failures' + site;
    if (found.error !== 'network' && found.error !== 'server_error') {
        if (dict.has(count)) {
            dict.delete(count);
        }
        return;
    }
    const failures = Number(dict.get(count) || 0) + 1;
    dict.set(count, String(failures));
    if (failures >= REST_AFTER) {
        keep(dict, 'rest' + site, found, REST_MS);
    }
}

// No timer of ours runs beside a fetch. A worker of njs 1.0.2 crashes when a request ends with its fetch still open,
// and in Debian's 0.8.9 a request that clears a timer after one never ends. So js_fetch_timeout is what bounds it.
async function ask(settings, ip) {
    let reply;
    let body;
    try {
        reply = await ngx.fetch(settings.baseUrl.replace(/\/+$/, '') + '/' + encodeURIComponent(ip), {
            headers: {
                Authorization: 'Bearer ' + settings.apiKey, Accept: 'application/json', 'User-Agent': USER_AGENT,
            },
        });
        body = await reply.text();
    } catch (err) {
        return { error: 'network', message: String(err.message || err) };
    }
    if (reply.status !== 200) {
        return failureOf(reply);
    }
    try {
        return recordOf(JSON.parse(body));
    } catch (err) {
        return { error: 'server_error', message: 'the answer isn\'t one the module can read' };
    }
}

// A 429 with no Retry-After is a used-up quota, which waiting a moment doesn't help.
function failureOf(reply) {
    switch (reply.status) {
    case 401:
        return { error: 'unauthorized', message: 'the API doesn\'t know this key' };
    case 403:
        return { error: 'forbidden', message: 'the key isn\'t allowed to look addresses up' };
    case 429:
        return reply.headers.get('Retry-After') === null
            ? { error: 'quota_exceeded', message: 'your organization\'s quota is used up' }
            : { error: 'rate_limited', message: 'too many lookups at once' };
    }
    return { error: 'server_error', message: 'the API answered ' + reply.status };
}

/** What the module keeps of an answer. A field your plan leaves out stays absent, which is not the same as false. */
function recordOf(answer) {
    if (typeof answer.ip !== 'string' || typeof answer.location !== 'object' || answer.location === null) {
        throw new Error('not a lookup');
    }
    const asn = answer.asn || {};
    const flags = {};
    SIGNALS.forEach((signal) => {
        if (typeof answer['is_' + signal] === 'boolean') {
            flags[signal] = answer['is_' + signal];
        }
    });
    const found = {
        flags: flags,
        country: text(answer.location.country),
        city: text(answer.location.city),
        asn: Number(asn.asn) || 0,
        asName: text(asn.name),
        networkType: text(asn.type),
        vpnProvider: text((answer.vpn || {}).provider),
        verifiedBot: (answer.bot || {}).verified === true,
        bots: typeof answer.bot === 'object',
    };
    if (answer.company) {
        found.company = {
            name: text(answer.company.name), domain: text(answer.company.domain), type: text(answer.company.type),
        };
    }
    return found;
}

// A misconfiguration is the same on every request, so each message is logged once in a while.
function say(r, message, everyMs) {
    const dict = ngx.shared.internetdata;
    const key = 'said:' + message;
    if (Date.now() < Number(dict.get(key) || 0)) {
        return;
    }
    dict.set(key, String(Date.now() + everyMs));
    r.error('internetdata: ' + message);
}

// ---- Addresses, as their 4 or 16 bytes

function parseAddress(address) {
    const written = text(address);
    if (!written.includes(':')) {
        return parseFour(written);
    }
    // A zone (fe80::1%eth0) names an interface of this server.
    const six = parseSix(written.split('%')[0]);
    // An IPv4-mapped IPv6 address is the IPv4 address it carries.
    return six !== undefined && six.slice(0, 12).join() === '0,0,0,0,0,0,0,0,0,0,255,255' ? six.slice(12) : six;
}

function parseFour(written) {
    const parts = written.split('.');
    const valid = parts.length === 4 && parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
    return valid ? parts.map(Number) : undefined;
}

function parseSix(written) {
    const last = written.slice(written.lastIndexOf(':') + 1);
    if (last.includes('.')) {
        // An IPv4 address at the end stands for the last two groups.
        const four = parseFour(last);
        return four === undefined ? undefined : parseSix(written.slice(0, written.length - last.length)
            + (four[0] * 256 + four[1]).toString(16) + ':' + (four[2] * 256 + four[3]).toString(16));
    }
    const halves = written.split('::').map((half) => (half === '' ? [] : half.split(':')));
    const before = halves[0];
    const after = halves[1] || [];
    const missing = 8 - before.length - after.length;
    if (halves.length > 2 || (halves.length === 2 ? missing < 1 : missing !== 0)) {
        return undefined;
    }
    let groups = before;
    for (let i = 0; i < missing; i++) {
        groups = groups.concat(['0']);
    }
    groups = groups.concat(after);
    if (!groups.every((group) => /^[0-9a-f]{1,4}$/i.test(group))) {
        return undefined;
    }
    const bytes = [];
    groups.forEach((group) => {
        const value = parseInt(group, 16);
        bytes.push(value >> 8, value & 255);
    });
    return bytes;
}

function parseRange(written) {
    const parts = written.split('/');
    const bytes = parseAddress(parts[0]);
    if (bytes === undefined || parts.length > 2 || (parts.length === 2 && !/^\d{1,3}$/.test(parts[1]))) {
        return undefined;
    }
    const width = bytes.length * 8;
    // An IPv4-mapped range counts its bits from the start of the IPv6 address.
    const prefix = parts.length === 1 ? width : Number(parts[1]) - (width === 32 && written.includes(':') ? 96 : 0);
    return prefix >= 0 && prefix <= width ? { bytes: bytes, prefix: prefix } : undefined;
}

function inRanges(address, ranges) {
    return ranges.some((range) => {
        if (range.bytes.length !== address.length) {
            return false;
        }
        const whole = range.prefix >> 3;
        const mask = 0xff00 >> (range.prefix & 7) & 255;
        return range.bytes.slice(0, whole).join() === address.slice(0, whole).join()
            && (mask === 0 || (range.bytes[whole] & mask) === (address[whole] & mask));
    });
}

const PRIVATE = [
    '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24',
    '192.0.2.0/24', '192.168.0.0/16', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3',
    '2001:db8::/32',
];

/** Whether an address can be a visitor's. A private one is a health check's, or that of a proxy nginx isn't told of. */
function isPublic(address) {
    // Every IPv6 address given out so far is in 2000::/3.
    return !inRanges(address, PRIVATE.map(parseRange)) && (address.length === 4 || address[0] >> 5 === 1);
}

// ---- The refusal

// How a refusal names each signal, and whether it is something the visitor can turn off.
const PHRASES = {
    vpn: ['through a VPN', true],
    tor: ['through Tor', true],
    pubproxy: ['through a proxy', true],
    resproxy: ['through a proxy', true],
    mobproxy: ['through a proxy', true],
    dcproxy: ['through a proxy', true],
    ispproxy: ['through a proxy', true],
    relay: ['through a privacy relay such as iCloud Private Relay', true],
    hosting: ['from a hosting or cloud network', false],
    smtp: ['from a mail server', false],
};

function refuse(r) {
    r.headersOut['Cache-Control'] = 'no-store';
    if (!text(r.headersIn.Accept).includes('text/html')) {
        r.headersOut['Content-Type'] = 'application/json';
        r.return(403, '{"error":"access denied"}');
        return;
    }
    r.headersOut['Content-Type'] = 'text/html; charset=utf-8';
    const signals = text(r.variables.internetdata_matched).split(',');
    // Your sentence is for people your rules refuse. One nobody could look up may be on no VPN at all.
    const own = signals.includes('unavailable') ? '' : text(r.variables.internetdata_block_message);
    r.return(403, page(own || reason(signals), r.remoteAddress));
}

function reason(signals) {
    if (signals.includes('unavailable')) {
        return 'This site couldn\'t check your connection just now. Try again in a minute.';
    }
    if (signals.length === 1 && signals[0] === 'country') {
        return 'This site isn\'t available in your country.';
    }
    const named = signals.filter((signal) => PHRASES[signal] !== undefined);
    if (named.length === 0) {
        return 'This site doesn\'t accept connections from the network you\'re on.';
    }
    const phrases = named.map((signal) => PHRASES[signal][0]).filter((phrase, i, all) => all.indexOf(phrase) === i);
    const last = phrases.pop();
    const all = phrases.length > 0 ? phrases.join(', ') + ' or ' + last : last;
    return 'This site doesn\'t accept connections ' + all + '.'
        + (named.some((signal) => PHRASES[signal][1]) ? ' Turn it off and reload the page.' : '');
}

function page(message, ip) {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Access denied</title>
<style>
:root { color-scheme: light dark; --fg: #1b1f24; --muted: #5b6470; --bg: #ffffff; --line: #d9dee4; }
@media (prefers-color-scheme: dark) { :root { --fg: #e6e9ed; --muted: #9aa4af; --bg: #14171b; --line: #2b3138; } }
body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.55 system-ui, sans-serif; }
main { max-width: 34rem; margin: 12vh auto; padding: 0 16px; }
h1 { font-size: 1.6rem; line-height: 1.25; margin: 0 0 1rem; }
code { font-size: 0.92em; overflow-wrap: anywhere; }
.details { color: var(--muted); font-size: 0.9rem; border-top: 1px solid var(--line); padding-top: 1rem; }
</style>
</head>
<body><main>
<h1>Access denied</h1>
<p>${escaped(message)}</p>
<p class="details">Your IP address: <code>${escaped(text(ip))}</code></p>
</main></body>
</html>
`;
}

function escaped(value) {
    return value.replace(/[&<>"']/g, (letter) => '&#' + letter.charCodeAt(0) + ';');
}

export default {
    access: access, auth: auth, refusal: refusal,
    // For the tests alone.
    judge: judge, parseRange: parseRange, inRanges: inRanges, parseAddress: parseAddress, isPublic: isPublic,
    readSettings: readSettings, reason: reason, recordOf: recordOf,
};
