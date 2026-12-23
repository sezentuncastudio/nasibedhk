// Adds an event sign-up to Shopify as a newsletter subscriber.
// Netlify environment variables: SHOPIFY_CLIENT_ID, SHOPIFY_CLIENT_SECRET
const SHOP = '97kcpd-ac.myshopify.com';
const API = `https://${SHOP}/admin/api/2026-07/graphql.json`;

const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const clean = (v, n = 100) => String(v || '').trim().slice(0, n);

async function getToken() {
  const r = await fetch(`https://${SHOP}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: (process.env.SHOPIFY_CLIENT_ID || '').trim(), client_secret: (process.env.SHOPIFY_CLIENT_SECRET || '').trim() })
  });
  if (!r.ok) {
    // Shopify names the reason in the page or JSON it sends back; no keys are included.
    const why = (await r.text()).replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>|<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    throw new Error('token ' + r.status + ' ' + why.slice(0, 300));
  }
  return (await r.json()).access_token;
}

async function gql(token, query, variables) {
  const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token }, body: JSON.stringify({ query, variables }) });
  const j = await r.json();
  if (!r.ok || j.errors) throw new Error('graphql ' + JSON.stringify(j.errors || r.status));
  return j.data;
}

const CREATE = `mutation($input: CustomerInput!) { customerCreate(input: $input) { customer { id } userErrors { field message } } }`;
const FIND = `query($q: String!) { customers(first: 1, query: $q) { nodes { id } } }`;
const CONSENT = `mutation($input: CustomerEmailMarketingConsentUpdateInput!) { customerEmailMarketingConsentUpdate(input: $input) { userErrors { message } } }`;
const TAGS = `mutation($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { userErrors { message } } }`;

export default async (req) => {
  if (req.method !== 'POST') return reply(405, { ok: false });
  try {
    const b = await req.json();
    if (b.website) return reply(200, { ok: true }); // honeypot
    const email = clean(b.email, 200).toLowerCase();
    if (!/^[^\s@"]+@[^\s@"]+\.[^\s@"]+$/.test(email)) return reply(400, { ok: false });
    const phone = clean(b.phone, 30);
    const interests = (Array.isArray(b.interests) ? b.interests : []).slice(0, 10).map(x => clean(x, 40)).filter(Boolean);
    const pieces = (Array.isArray(b.pieces) ? b.pieces : []).slice(0, 40).map(x => clean(x, 80)).filter(Boolean);
    const notes = clean(b.notes, 600);
    const tags = ['newsletter', 'event', ...interests];
    const consent = { marketingState: 'SUBSCRIBED', marketingOptInLevel: 'SINGLE_OPT_IN', consentUpdatedAt: new Date().toISOString() };
    const input = {
      email, firstName: clean(b.firstName), lastName: clean(b.lastName), tags,
      note: `Event sign-up. Phone: ${phone}. Pieces: ${pieces.join('; ') || '-'}. Interested in: ${interests.join(', ') || '-'}. Notes: ${notes || '-'}`,
      emailMarketingConsent: consent
    };
    let e164 = phone.replace(/[\s()-]/g, '');
    if (/^0\d{10}$/.test(e164)) e164 = '+9' + e164;

    const token = await getToken();
    let res = (await gql(token, CREATE, { input: /^\+\d{8,15}$/.test(e164) ? { ...input, phone: e164 } : input })).customerCreate;
    // A phone number Shopify rejects (invalid or already used) stays in the note only.
    if (res.userErrors.some(e => (e.field || []).includes('phone'))) res = (await gql(token, CREATE, { input })).customerCreate;
    if (res.customer) return reply(200, { ok: true });

    const found = (await gql(token, FIND, { q: `email:"${email}"` })).customers.nodes[0];
    if (!found) throw new Error(JSON.stringify(res.userErrors));
    const c = (await gql(token, CONSENT, { input: { customerId: found.id, emailMarketingConsent: consent } })).customerEmailMarketingConsentUpdate;
    if (c.userErrors.length) throw new Error(JSON.stringify(c.userErrors));
    await gql(token, TAGS, { id: found.id, tags });
    return reply(200, { ok: true });
  } catch (err) {
    console.error(err.message);
    return reply(502, { ok: false });
  }
};
