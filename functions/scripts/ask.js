#!/usr/bin/env node
/**
 * Ask questions about your spending in natural language.
 * Usage: node scripts/ask.js [--from +14165551234] "how much did I spend last month?"
 *
 * Answers come from one account's receipts only (--from, or the first
 * ALLOWED_PHONES number), using the same read tools as the MCP server, so
 * every number matches the web app, texts and recap.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { initializeAdminApp } = require('../lib/admin');
const { READ_TOOLS, runReadTool } = require('../lib/mcp-read-tools');
const { loadAllReceipts, subscriptionsFromDocs } = require('../lib/query');
const { parsePhones } = require('../lib/phones');

initializeAdminApp();

function loadDotenv(filePath) {
  if (!fs.existsSync(filePath)) return;
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match || process.env[match[1]]) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    process.env[match[1]] = value;
  }
}

function getSecret(name) {
  const version = process.env.SMOKE_SECRET_VERSION || '1';
  try {
    return execFileSync('firebase', ['functions:secrets:access', `${name}@${version}`], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch (_) { return ''; }
}

function getConfig(name) {
  return process.env[name] || getSecret(name) || '';
}

const SUBSCRIPTIONS_TOOL = {
  name: 'get_subscriptions',
  description: 'Recurring subscriptions, one per store, with how often each charges, its typical amount, last charge and monthly and yearly cost, plus ones that seem to have ended and the monthly overhead (CAD; other currencies listed separately).',
  inputSchema: { type: 'object', properties: {} },
};

// MCP tools use JSON Schema; Gemini takes a smaller OpenAPI-style subset with
// upper-case types, so keep only the fields it understands.
function geminiSchema(schema) {
  const out = { type: String(schema.type || 'object').toUpperCase() };
  if (schema.description) out.description = schema.description;
  if (schema.enum) out.enum = schema.enum;
  if (schema.properties) {
    out.properties = Object.fromEntries(Object.entries(schema.properties).map(([key, value]) => [key, geminiSchema(value)]));
  }
  if (schema.required) out.required = schema.required;
  return out;
}

const TOOLS = [...READ_TOOLS, SUBSCRIPTIONS_TOOL];
const FUNCTION_DECLARATIONS = TOOLS.map(({ name, description, inputSchema }) => ({ name, description, parameters: geminiSchema(inputSchema) }));

async function runTool(name, from, args) {
  if (name === SUBSCRIPTIONS_TOOL.name) {
    return subscriptionsFromDocs((await loadAllReceipts(from)).map((doc) => doc.data()));
  }
  if (!READ_TOOLS.some((tool) => tool.name === name)) throw new Error(`Unknown tool: ${name}`);
  return (await runReadTool(name, from, args)).data;
}

function senderFrom(argv) {
  const index = argv.indexOf('--from');
  if (index !== -1) return { from: argv[index + 1] || '', rest: argv.filter((_, i) => i !== index && i !== index + 1) };
  return { from: parsePhones(getConfig('ALLOWED_PHONES'))[0] || '', rest: argv };
}

async function ask(question, from) {
  const apiKey = getConfig('GEMINI_API_KEY');
  if (!apiKey) throw new Error('Missing GEMINI_API_KEY');

  const genAI = new GoogleGenerativeAI(apiKey);
  const model = genAI.getGenerativeModel({
    model: 'gemini-2.5-flash',
    tools: [{ functionDeclarations: FUNCTION_DECLARATIONS }],
    systemInstruction: `You are a personal spending assistant for a receipt-tracking app called Slip.
The user has logged receipts via MMS. Answer spending questions concisely using the available tools.
Amounts are in the receipt's original currency (usually CAD). Be direct and use numbers.
Today's date is ${new Date().toISOString().slice(0, 10)}.
When the user says "last month", "this year", etc., compute the exact month or dates yourself and pass them to the tools.`,
  });

  const chat = model.startChat();
  let response = await chat.sendMessage(question);

  // Agentic loop: keep calling tools until Gemini gives a text response
  while (true) {
    const parts = response.response.candidates?.[0]?.content?.parts ?? [];
    const toolCalls = parts.filter(p => p.functionCall);

    if (toolCalls.length === 0) {
      return response.response.text();
    }

    const toolResults = await Promise.all(
      toolCalls.map(async part => {
        const { name, args } = part.functionCall;
        try {
          const result = await runTool(name, from, args);
          return { functionResponse: { name, response: { result } } };
        } catch (err) {
          return { functionResponse: { name, response: { error: err.message } } };
        }
      })
    );

    response = await chat.sendMessage(toolResults);
  }
}

async function main() {
  loadDotenv(path.join(__dirname, '..', '.env'));

  const { from, rest } = senderFrom(process.argv.slice(2));
  const question = rest.join(' ').trim();
  if (!question) {
    console.error('Usage: node scripts/ask.js [--from +14165551234] "your question here"');
    process.exit(1);
  }
  if (!from) {
    console.error('Pass --from or set ALLOWED_PHONES to choose whose receipts to ask about');
    process.exit(1);
  }

  try {
    const answer = await ask(question, from);
    console.log(answer);
  } catch (err) {
    console.error('Error:', err.message);
    process.exit(1);
  }
}

main();
