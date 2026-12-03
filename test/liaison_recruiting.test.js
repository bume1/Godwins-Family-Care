// The Community Care Liaison role, made ready to recruit for (owner,
// 2026-12-03): the public job page says what the agreed terms say, the Careers
// list shows the role, and the Sales Portal names whoever is on the sales team
// today instead of a hard-coded list.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const sp = require('../salesPortal');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('the job page matches the agreed terms', () => {
  const html = read('website/pages/careers__community-care-liaison.html');
  // The agreed terms give no stipend; the page used to promise one.
  assert.doesNotMatch(html, /stipend is provided/i);
  assert.match(html, /you supply your own phone, computer and reliable internet/);
  assert.match(html, /You start at 6 hours a week, and each client you place on service adds 2 hours, up to 12/);
  assert.match(html, /\$200 minimum in month one and \$90 a month through month twelve/);
  assert.match(html, /commission runs for 24 months, after which the client becomes a house account/);
  assert.doesNotMatch(html, /uncapped/i);
  assert.match(html, /<title>Community Care Liaison \(Remote, Part-Time\) \| Godwins Family Care<\/title>/);
});

test('the job page carries JobPosting data a search engine can read', () => {
  const html = read('website/pages/careers__community-care-liaison.html');
  const m = html.match(/<script type="application\/ld\+json" class="gfc-job-posting">([\s\S]*?)<\/script>/);
  assert.ok(m, 'JobPosting block present');
  const j = JSON.parse(m[1]);
  assert.strictEqual(j['@type'], 'JobPosting');
  assert.strictEqual(j.employmentType, 'PART_TIME');
  assert.strictEqual(j.jobLocationType, 'TELECOMMUTE');
  assert.ok(j.applicantLocationRequirements, 'a remote posting must say where applicants may live');
  assert.deepStrictEqual([j.baseSalary.currency, j.baseSalary.value.value, j.baseSalary.value.unitText], ['USD', 18, 'HOUR']);
  assert.ok(Date.parse(j.validThrough) > Date.parse(j.datePosted));
  assert.match(j.hiringOrganization.logo, /\/wp-content\/uploads\//);
  // The logo it names is one the media fetch copies.
  const listed = read('website/media-manifest.txt').split('\n').map(s => s.trim());
  assert.ok(listed.includes(new URL(j.hiringOrganization.logo).pathname));
});

test('the Careers page lists the role, and no page misspells a role', () => {
  const careers = read('website/pages/careers.html');
  assert.match(careers, /<div class="job-row-title">Community Care Liaison<\/div>/);
  assert.match(careers, /<a href="\/careers\/community-care-liaison" class="view-button">View Position<\/a>/);
  for (const f of fs.readdirSync(path.join(root, 'website', 'pages')).filter(n => n.endsWith('.html'))) {
    assert.doesNotMatch(read(path.join('website', 'pages', f)), /Liason|Practioner/, f);
  }
});

test('the sales team is everyone active with the Sales Portal, by first name', () => {
  const users = [
    { id: 'a', name: 'Dr. Bianca Ume', role: 'admin' },
    { id: 'm', name: 'Maya Manager', role: 'manager' },
    { id: 'l', name: 'Lia Newhire', role: 'liaison' },
    { id: 'o', name: 'Olga Oldhire', role: 'liaison', accountStatus: 'inactive' },
    { id: 'p', name: 'Pat Provider', role: 'provider' },
    { id: 'n', name: 'Nia Second', preferredName: 'Ni', role: 'liaison' },
    { id: 'x', name: 'Lia Other', role: 'manager' }
  ];
  const canOpen = (u) => ['admin', 'manager', 'liaison'].includes(u.role);
  // Liaisons first, the owner last; inactive and no-access people left out;
  // the honorific dropped; a repeated first name listed once.
  assert.deepStrictEqual(sp.salesTeam(users, canOpen), ['Lia', 'Ni', 'Maya', 'Bianca']);
  assert.strictEqual(sp.firstNameOf({ name: 'Dr Bianca Ume' }), 'Bianca');
  assert.strictEqual(sp.firstNameOf({ name: 'Dr.' }), 'Dr');
  assert.strictEqual(sp.firstNameOf({ name: '<script>' }), 'script');
  assert.deepStrictEqual(sp.salesTeam(null, canOpen), []);
});

test('the team reaches the page safely, before the page script runs', () => {
  const html = '<html><head><title>x</title></head><body><script>use()</script></body></html>';
  const out = sp.rewrite(html, 't', { team: ['Lia', '</script><b>'], me: 'Lia' });
  const head = out.slice(0, out.indexOf('<title>'));
  assert.match(head, /window\.GFC_SALES_TEAM=\["Lia","\\u003c\/script>\\u003cb>"\];window\.GFC_SALES_ME="Lia";/);
  // Someone not on the team is never preselected.
  assert.match(sp.rewrite(html, 't', { team: ['Lia'], me: 'Pat' }), /window\.GFC_SALES_ME="";/);
  // Without a team nothing is injected.
  assert.doesNotMatch(sp.rewrite(html, 't', {}), /GFC_SALES_TEAM/);
});

test('the map and the task board read the team; nobody is hard-coded', () => {
  const tasks = read('sales-portal/docs/tasks.html');
  const map = read('sales-portal/docs/map.html');
  assert.doesNotMatch(tasks, /data-who="(Kate|Jasleen|Bianca)"|<option>(Kate|Jasleen|Bianca)<\/option>/);
  assert.match(tasks, /window\.GFC_SALES_TEAM/);
  assert.match(tasks, /TASKS=res\.tasks\|\|\[\]; buildOwners\(\); renderTasks\(\);/);
  assert.doesNotMatch(map, /reps:\['Bianca','Jasleen','Kate'\]/);
  assert.match(map, /REPS=teamReps\(payload\.reps\|\|REPS\)/);
  const src = read('server.js');
  const route = src.slice(src.indexOf("app.get('/sales/doc/:id'"), src.indexOf("app.get('/sales/files/:name'"));
  assert.match(route, /\['map', 'tasks'\]\.includes\(req\.params\.id\)/);
  assert.match(route, /salesPortal\.salesTeam\(await getUsers\(\), u => u\.role === config\.ROLES\.ADMIN \|\| accountTypes\.hasModule\(u, 'sales'\)\)/);
});

test('the portal playbook, pay sheet and script are current', () => {
  const pb = read('sales-portal/docs/playbook.html');
  assert.match(pb, /<b>Marjorie Bajo<\/b><\/td><td>Clinical Operations Coordinator\./);
  assert.doesNotMatch(pb, /Kate|Rippling|Hubstaff|470-913-6705/);
  assert.match(pb, /v2\.6 · December 2026/);
  assert.doesNotMatch(read('sales-portal/docs/paysheet.html'), /Texas/);
  assert.doesNotMatch(read('sales-portal/docs/start.html'), /this is Jasleen/);
});

test('onboarding issues the v2.6 Playbook and a Training Plan that opens', () => {
  const { SOURCES } = require('../onboarding/sources');
  assert.strictEqual(SOURCES.LIAISON_PLAYBOOK.driveFileId, '1KyWDI5jLVnwh27vkOyH-ikCv-SK503zE');
  assert.strictEqual(SOURCES.LIAISON_PLAYBOOK.transcribedFromVersion, '2.6');
  const G = require('../onboarding/chapterG');
  const plan = G.ACKNOWLEDGMENTS.find(a => a.id === 'LIAISON_TRAINING_PLAN');
  assert.deepStrictEqual(plan.driveFileIds, ['1_lSNnFmO6M6OVEwYacFMj1XsH7uDY1c_']);
  assert.strictEqual(G.ACKNOWLEDGMENTS.find(a => a.id === 'LIAISON_PLAYBOOK').version, '2.6');
});
