#!/usr/bin/env node

/**
 * auto-apply.mjs
 *
 * End-to-end helper for a single job URL:
 * 1. Extract the JD from a Greenhouse/PlayStation-style page.
 * 2. Save the JD locally.
 * 3. Run the Gemini evaluator.
 * 4. Generate a tailored resume PDF.
 * 5. Fill the Greenhouse application form in a visible browser.
 *
 * Safety: this script never clicks "Submit application". It stops for review.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { resolve, dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';
import yaml from 'js-yaml';
import { chromium } from 'playwright';

const ROOT = dirname(fileURLToPath(import.meta.url));

const QUESTION_IDS = {
  linkedin: 'question_15691141004',
  workedForSony: 'question_15691145004',
  authorized: 'question_15691146004',
  sponsorship: 'question_15691147004',
  relocation: 'question_15691148004',
  related: 'question_15691149004',
  relatedDetails: 'question_15691150004',
  certify: 'question_15691151004',
  gender: '4024662004',
  genderIdentity: '4024663004',
  pronouns: '4024664004',
  sexualOrientation: '4024665004',
  hispanicLatinx: '4024666004',
  raceEthnicity: '4024667004',
  protectedVeteran: '4024668004',
  disability: '4024669004',
};

function parseArgs(argv) {
  const out = {
    answers: 'config/application-answers.yml',
    model: 'gemini-2.5-flash-lite',
    headless: false,
    skipEval: false,
    prepareOnly: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--url') out.url = argv[++i];
    else if (arg === '--answers') out.answers = argv[++i];
    else if (arg === '--model') out.model = argv[++i];
    else if (arg === '--headless') out.headless = true;
    else if (arg === '--skip-eval') out.skipEval = true;
    else if (arg === '--prepare-only') out.prepareOnly = true;
    else if (arg === '--help' || arg === '-h') out.help = true;
  }
  return out;
}

function usage() {
  console.log(`
Usage:
  npm run auto:apply -- --url "https://careers.playstation.com/software-engineer-ii-data-platform/job/5836234004"

Options:
  --answers <path>    Defaults to config/application-answers.yml
  --model <name>      Defaults to gemini-2.5-flash-lite
  --prepare-only      Extract JD, evaluate, and generate resume, but do not open/fill the form
  --skip-eval         Skip Gemini evaluation
  --headless          Fill in headless browser mode for debugging only

Before filling forms:
  Copy config/application-answers.example.yml to config/application-answers.yml
  and complete every required answer.
`);
}

function slugify(value) {
  return String(value || 'job')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 90);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function readAnswers(path) {
  if (!existsSync(path)) return null;
  return yaml.load(readFileSync(path, 'utf-8')) || {};
}

function requiredAnswerErrors(answers) {
  if (!answers) {
    return [`Missing answers file: config/application-answers.yml`];
  }
  const checks = [
    ['candidate.first_name', answers.candidate?.first_name],
    ['candidate.last_name', answers.candidate?.last_name],
    ['candidate.email', answers.candidate?.email],
    ['candidate.phone', answers.candidate?.phone],
    ['candidate.country', answers.candidate?.country],
    ['candidate.city', answers.candidate?.city],
    ['candidate.linkedin', answers.candidate?.linkedin],
    ['greenhouse.worked_for_sony_previously', answers.greenhouse?.worked_for_sony_previously],
    ['greenhouse.authorized_to_work_us', answers.greenhouse?.authorized_to_work_us],
    ['greenhouse.requires_sponsorship', answers.greenhouse?.requires_sponsorship],
    ['greenhouse.needs_relocation_assistance', answers.greenhouse?.needs_relocation_assistance],
    ['greenhouse.related_to_sie_employee', answers.greenhouse?.related_to_sie_employee],
    ['greenhouse.certify_application_true', answers.greenhouse?.certify_application_true],
    ['greenhouse.gender', answers.greenhouse?.gender],
    ['greenhouse.gender_identity', answers.greenhouse?.gender_identity],
    ['greenhouse.pronouns', answers.greenhouse?.pronouns],
    ['greenhouse.sexual_orientation', answers.greenhouse?.sexual_orientation],
    ['greenhouse.hispanic_latinx', answers.greenhouse?.hispanic_latinx],
    ['greenhouse.race_ethnicity', answers.greenhouse?.race_ethnicity],
    ['greenhouse.protected_veteran', answers.greenhouse?.protected_veteran],
    ['greenhouse.disability', answers.greenhouse?.disability],
  ];
  return checks.filter(([, value]) => value === undefined || value === null || value === '').map(([key]) => key);
}

async function extractJob(url) {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await page.waitForTimeout(2500);

    const data = await page.evaluate(() => {
      const title = document.querySelector('h1')?.innerText?.trim() || document.title.trim();
      const text = document.body.innerText.trim();
      const apply = Array.from(document.querySelectorAll('a'))
        .map(a => ({ text: a.innerText.trim(), href: a.href }))
        .find(a => /apply/i.test(a.text) && /greenhouse|job-boards/i.test(a.href));
      const locationMatch = text.match(/Location\(s\):\s*([\s\S]*?)\n(?:Date Posted|Job ID|Apply)/i)
        || text.match(/\n(United States,[^\n]+)\n/);
      return {
        title,
        text,
        applyUrl: apply?.href || location.href,
        location: locationMatch?.[1]?.replace(/\s+/g, ' ').trim() || '',
      };
    });

    const isPlayStation = /playstation|sonyinteractive/i.test(url + ' ' + data.text);
    const company = isPlayStation ? 'PlayStation Global' : 'Unknown Company';
    return { ...data, company, sourceUrl: url };
  } finally {
    await browser.close();
  }
}

function saveJd(job) {
  mkdirSync(join(ROOT, 'jds'), { recursive: true });
  const file = join(ROOT, 'jds', `${slugify(job.company)}-${slugify(job.title)}.md`);
  const content = `# ${job.title}

**Company:** ${job.company}
**Location:** ${job.location || 'Not specified'}
**Source:** ${job.sourceUrl}
**Apply URL:** ${job.applyUrl}

---

${job.text}
`;
  writeFileSync(file, content, 'utf-8');
  return file;
}

function runEvaluator(jdPath, model) {
  console.log(`\n[2/5] Running Gemini evaluation (${model})...`);
  const result = spawnSync(process.execPath, ['gemini-eval.mjs', '--model', model, '--file', jdPath], {
    cwd: ROOT,
    stdio: 'inherit',
    shell: false,
  });
  if (result.status !== 0) {
    console.warn('\nWarning: evaluator failed. Continuing with resume generation and form prep.');
  }
}

function resumeHtml(job) {
  const title = escapeHtml(job.title);
  const company = escapeHtml(job.company);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Manish Badugu - ${title}</title>
<style>
  @font-face { font-family: 'Space Grotesk'; src: url('./fonts/space-grotesk-latin.woff2') format('woff2'); font-weight: 300 700; }
  @font-face { font-family: 'DM Sans'; src: url('./fonts/dm-sans-latin.woff2') format('woff2'); font-weight: 100 1000; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: 'DM Sans', Arial, sans-serif; font-size: 10.5px; line-height: 1.4; color: #202234; background: #fff; }
  .page { max-width: 7.4in; margin: 0 auto; }
  h1 { margin: 0 0 5px; font-family: 'Space Grotesk', Arial, sans-serif; font-size: 27px; line-height: 1.1; }
  .bar { height: 2px; background: #1f7a83; margin-bottom: 8px; }
  .contact { display: flex; flex-wrap: wrap; gap: 5px 10px; color: #4d5261; margin-bottom: 13px; }
  .section { margin-bottom: 11px; break-inside: avoid; }
  .section-title { margin-bottom: 6px; padding-bottom: 3px; border-bottom: 1px solid #d8dde6; color: #1f7a83; font-family: 'Space Grotesk', Arial, sans-serif; font-size: 11.5px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; }
  .skills { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 14px; }
  .job { margin-bottom: 9px; break-inside: avoid; }
  .job-top { display: flex; justify-content: space-between; gap: 12px; font-weight: 700; }
  .company { color: #583b91; }
  .role { font-weight: 700; margin: 1px 0 4px; }
  ul { margin: 4px 0 0 17px; padding: 0; }
  li { margin-bottom: 3px; }
  .project-title, .degree { font-weight: 700; }
</style>
</head>
<body>
<main class="page">
  <header>
    <h1>Manish Badugu</h1>
    <div class="bar"></div>
    <div class="contact"><span>901-286-5497</span><span>|</span><span>badugu.m7@gmail.com</span><span>|</span><span>United States</span></div>
  </header>

  <section class="section">
    <div class="section-title">Professional Summary</div>
    <div>Data Engineer with 4+ years of experience building scalable ETL/ELT pipelines, data ingestion frameworks, and cloud data platforms. Strong fit for ${company}'s ${title} role through hands-on work with Python, SQL, Apache Spark, GCP, BigQuery, Dataflow, Pub/Sub, Airflow, Cloud Composer, CI/CD, monitoring, and production data reliability. Experienced with batch and near real-time pipelines, structured and semi-structured data, performance optimization, data quality checks, and cross-functional collaboration.</div>
  </section>

  <section class="section">
    <div class="section-title">Core Skills</div>
    <div class="skills">
      <div><strong>Data Platforms:</strong> ETL/ELT pipelines, data platform services, ingestion frameworks, analytics systems</div>
      <div><strong>Languages:</strong> Python, SQL, Bash</div>
      <div><strong>Cloud/Data:</strong> GCP, BigQuery, Dataflow, Pub/Sub, Dataproc, relational databases</div>
      <div><strong>Distributed Systems:</strong> Apache Spark, Airflow, Cloud Composer, near real-time processing</div>
      <div><strong>Reliability:</strong> monitoring, logging, error handling, data validation, fault tolerance</div>
      <div><strong>Engineering:</strong> Linux, Docker, Git, CI/CD pipelines, Agile/Scrum, documentation</div>
    </div>
  </section>

  <section class="section">
    <div class="section-title">Experience</div>
    <div class="job">
      <div class="job-top"><span class="company">Tech Solutions Inc. - TX, USA</span><span>Jan 2025 - Present</span></div>
      <div class="role">Data Engineer</div>
      <ul>
        <li>Designed and built scalable ETL pipelines processing 5+ TB/day for enterprise analytics and reporting systems.</li>
        <li>Developed reusable Python data ingestion frameworks, improving pipeline development efficiency by 30%.</li>
        <li>Implemented batch and near real-time data pipelines using Dataflow and Pub/Sub for data ingestion and platform workflows.</li>
        <li>Built complex SQL transformations in BigQuery to support high-performance analytical queries and internal consumers.</li>
        <li>Optimized Apache Spark processing jobs, improving transformation performance by 40%.</li>
        <li>Developed Airflow and Cloud Composer workflows for scheduling, monitoring, and dependency management.</li>
        <li>Implemented logging, monitoring, validation, and error-handling mechanisms to improve platform reliability and fault tolerance.</li>
        <li>Collaborated with cross-functional teams to align pipelines with business requirements, data models, and analytics needs.</li>
      </ul>
    </div>
    <div class="job">
      <div class="job-top"><span class="company">Temenos Inc. - India</span><span>Sept 2019 - Nov 2022</span></div>
      <div class="role">Data / Quality Analyst</div>
      <ul>
        <li>Developed ETL pipelines using SQL and Python to integrate relational source data into enterprise data warehouses.</li>
        <li>Built near real-time ingestion pipelines using Pub/Sub to support streaming data processing use cases.</li>
        <li>Implemented data validation and quality checks to improve consistency across ingestion and transformation layers.</li>
        <li>Optimized SQL queries and partition strategies, reducing query cost by 25% and improving retrieval performance.</li>
        <li>Contributed to Agile pipeline design, deployment, troubleshooting, and continuous improvement activities.</li>
      </ul>
    </div>
  </section>

  <section class="section">
    <div class="section-title">Projects</div>
    <div><span class="project-title">Real-Time Streaming Data Pipeline (GCP):</span> Built a Pub/Sub and Dataflow pipeline to ingest real-time application logs, transform events in Python, and store structured data in BigQuery for analytics and dashboards.</div>
    <div><span class="project-title">Automated Defect Detection Analytics:</span> Designed anomaly detection workflows for production datasets, reducing manual inspection time by 40%.</div>
  </section>

  <section class="section">
    <div class="section-title">Education</div>
    <div class="degree">Master of Science in Computer and Information Systems</div>
    <div>Christian Brothers University, Memphis, TN - Dec 2024</div>
    <div class="degree">Bachelor of Engineering in Electronics and Communication Engineering</div>
  </section>
</main>
</body>
</html>`;
}

function generateResume(job) {
  console.log('\n[3/5] Generating tailored resume PDF...');
  mkdirSync(join(ROOT, 'output'), { recursive: true });
  const base = `manish-badugu-${slugify(job.company)}-${slugify(job.title)}`;
  const htmlPath = join(ROOT, 'output', `${base}.html`);
  const pdfPath = join(ROOT, 'output', `${base}.pdf`);
  writeFileSync(htmlPath, resumeHtml(job), 'utf-8');
  const result = spawnSync(process.execPath, ['generate-pdf.mjs', htmlPath, pdfPath, '--format=letter'], {
    cwd: ROOT,
    stdio: 'inherit',
    shell: false,
  });
  if (result.status !== 0) {
    throw new Error('PDF generation failed');
  }
  return { htmlPath, pdfPath };
}

async function fillText(page, selector, value) {
  if (!value) return;
  const loc = page.locator(selector).first();
  await loc.scrollIntoViewIfNeeded();
  await loc.fill(String(value));
}

async function chooseCombo(page, id, value) {
  if (!value) return;
  const loc = page.locator(`[id="${id}"]`).first();
  await loc.scrollIntoViewIfNeeded();
  await loc.click();
  await loc.fill(String(value));
  await page.waitForTimeout(500);
  const exact = page.getByRole('option', { name: new RegExp(`^${escapeRegExp(String(value))}$`, 'i') }).first();
  if (await exact.count()) {
    await exact.click();
  } else {
    await page.keyboard.press('Enter');
  }
  await page.waitForTimeout(250);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function fillApplication(job, answers, pdfPath, headless) {
  console.log('\n[4/5] Opening application form and filling configured fields...');
  const browser = await chromium.launch({ headless });
  const page = await browser.newPage();
  await page.goto(job.applyUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForTimeout(3500);

  const c = answers.candidate || {};
  const g = answers.greenhouse || {};

  await fillText(page, '#first_name', c.first_name);
  await fillText(page, '#last_name', c.last_name);
  await fillText(page, '#preferred_name', c.preferred_name);
  await fillText(page, '#email', c.email);
  await chooseCombo(page, 'country', c.country);
  await fillText(page, '#phone', c.phone);
  await fillText(page, '#candidate-location', c.city);
  await page.keyboard.press('Tab');

  await page.locator('#resume').setInputFiles(pdfPath);
  await fillText(page, `#${QUESTION_IDS.linkedin}`, c.linkedin);

  await chooseCombo(page, QUESTION_IDS.workedForSony, g.worked_for_sony_previously);
  await chooseCombo(page, QUESTION_IDS.authorized, g.authorized_to_work_us);
  await chooseCombo(page, QUESTION_IDS.sponsorship, g.requires_sponsorship);
  await chooseCombo(page, QUESTION_IDS.relocation, g.needs_relocation_assistance);
  await chooseCombo(page, QUESTION_IDS.related, g.related_to_sie_employee);
  await fillText(page, `#${QUESTION_IDS.relatedDetails}`, g.related_employee_details);
  await chooseCombo(page, QUESTION_IDS.certify, g.certify_application_true);

  await chooseCombo(page, QUESTION_IDS.gender, g.gender);
  await chooseCombo(page, QUESTION_IDS.genderIdentity, g.gender_identity);
  await chooseCombo(page, QUESTION_IDS.pronouns, g.pronouns);
  await chooseCombo(page, QUESTION_IDS.sexualOrientation, g.sexual_orientation);
  await chooseCombo(page, QUESTION_IDS.hispanicLatinx, g.hispanic_latinx);
  await chooseCombo(page, QUESTION_IDS.raceEthnicity, g.race_ethnicity);
  await chooseCombo(page, QUESTION_IDS.protectedVeteran, g.protected_veteran);
  await chooseCombo(page, QUESTION_IDS.disability, g.disability);

  if (g.retain_data_for_future_roles) {
    await page.locator('#gdpr_retention_consent_given_1').check();
  }
  if (g.consent_demographic_processing) {
    await page.locator('#gdpr_demographic_data_consent_given_1').check();
  }

  await page.locator('button[type="submit"]').scrollIntoViewIfNeeded();
  console.log('\n[5/5] Form is prepared. Review every field in the browser.');
  console.log('Safety stop: this script will NOT click "Submit application".');
  console.log('Leave this terminal running while you review the browser. Press Ctrl+C when done.');
  await page.waitForTimeout(60 * 60 * 1000);
  await browser.close();
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.url) {
    usage();
    process.exit(args.help ? 0 : 1);
  }

  console.log('[1/5] Extracting job description...');
  const job = await extractJob(args.url);
  console.log(`Found: ${job.company} - ${job.title}`);
  console.log(`Apply URL: ${job.applyUrl}`);

  const jdPath = saveJd(job);
  console.log(`Saved JD: ${jdPath}`);

  if (!args.skipEval) {
    runEvaluator(jdPath, args.model);
  }

  const { pdfPath } = generateResume(job);
  console.log(`Tailored PDF: ${pdfPath}`);

  if (args.prepareOnly) {
    console.log('\nPrepare-only complete. Use without --prepare-only to fill the application form.');
    return;
  }

  const answersPath = resolve(ROOT, args.answers);
  const answers = readAnswers(answersPath);
  const missing = requiredAnswerErrors(answers);
  if (missing.length > 0) {
    console.log('\nCannot fill the application yet. Complete these fields first:');
    for (const item of missing) console.log(`  - ${item}`);
    console.log(`\nCreate/edit: ${answersPath}`);
    console.log('Tip: copy config/application-answers.example.yml to config/application-answers.yml');
    return;
  }

  await fillApplication(job, answers, pdfPath, args.headless);
}

main().catch((err) => {
  console.error(`\nAuto-apply failed: ${err.message}`);
  process.exit(1);
});
