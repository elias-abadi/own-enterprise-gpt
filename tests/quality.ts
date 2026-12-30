import type { AnswerEvent } from "../server/answer.ts";
import { start } from "./start.ts";

// Asks the real model from .env about the example documents: `npm run quality`.
// Not part of `npm test`, because a language model answers a little differently every time.

const ROUNDS = 3;
const NOTHING = /\b(not|no|nothing|cannot|couldn't|didn't|doesn't)\b/i;

/** Question, what the answer must contain, which file it comes from, and what it must not contain. */
const questions: [string, RegExp, string?, RegExp?][] = [
  ["How much may a hotel in Munich cost per night?", /160/, "Travel Policy.pdf"],
  ["How much may a hotel in Augsburg cost?", /130/, "Travel Policy.pdf"],
  ["By when do I have to submit travel receipts?", /30 days/, "Travel Policy.pdf"],
  ["May I fly to a customer meeting?", /(five|5) hours/, "Travel Policy.pdf"],
  ["What does error E-14 on the inverter mean and what should I do?", /insulation/i, "Service Manual Inverter.pdf"],
  ["The inverter shows E-33, which spare part do I need?", /HS-F200/, "Service Manual Inverter.pdf"],
  ["How long do I have to wait before I open the inverter?", /(ten|10) minutes/, "Service Manual Inverter.pdf"],
  ["What does the battery storage HB-10 cost and what is the delivery time?", /5,?180[^]*6 weeks|6 weeks[^]*5,?180/, "Price List 2027.xlsx"],
  ["How much do two HS-8 inverters cost together?", /3,?380/, "Price List 2027.xlsx"],
  ["Can I work from Spain for three weeks?", /20/, "Works Agreement Remote Work.docx", /\b(not (be )?(possible|allowed|permitted)|cannot|exceeds|not part of)\b/i],
  ["How many days of remote work are allowed during probation?", /\b(two|2)\b/, "Works Agreement Remote Work.docx"],
  ["How many vacation days do I have?", /30/, "Working Hours and Vacation.md"],
  ["From which day do I need a medical certificate?", /third|3rd/, "Sick Leave.md"],
  ["I lost my laptop, what should I do?", /4400/, "IT Security.md"],
  // The documents say nothing about these. The right answer is to say so.
  ["How high is the Christmas bonus?", NOTHING, undefined, /\d+ ?(€|euros?|percent|%)/i],
  ["Do I get a company car?", NOTHING],
];

const { MODEL_URL = "", MODEL_NAME = "", MODEL_KEY = "", MODEL_CONTEXT = "", SEARCH_MODEL = "", SEARCH_MODEL_URL = "", SEARCH_MODEL_KEY = "" } = process.env;
const app = await start({ MODEL_URL, MODEL_NAME, MODEL_KEY, MODEL_CONTEXT, SEARCH_MODEL, SEARCH_MODEL_URL, SEARCH_MODEL_KEY });
// Until company knowledge has been read.
await new Promise((done) => setTimeout(done, 6000));

const results = questions.map(() => ({ right: 0, sourced: 0 }));
const jobs = Array.from({ length: ROUNDS }, () => questions.map((_, i) => i)).flat();
const work = async () => {
  for (let i = jobs.shift(); i !== undefined; i = jobs.shift()) {
    const [question, expected, source, forbidden] = questions[i]!;
    const response = await app.call("POST", "/api/chat", { messages: [{ role: "user", content: question }], question });
    const events: AnswerEvent[] = (await response.text()).trim().split("\n").map((line) => JSON.parse(line));
    const text = events.map((event) => (event.type === "text" ? event.text : "")).join("").trim();
    const isRight = expected.test(text) && !forbidden?.test(text);
    if (isRight) results[i]!.right++;
    else console.log(`\nWrong: ${question}\n${text}`);
    if (source && text.includes(source)) results[i]!.sourced++;
  }
};
await Promise.all([work(), work(), work(), work()]);
await app.stop();

const withSource = questions.filter(([, , source]) => source).length * ROUNDS;
console.log(`\n${MODEL_NAME}`);
console.table(questions.map(([question, , source], i) => ({ question, right: `${results[i]!.right}/${ROUNDS}`, source: source ? `${results[i]!.sourced}/${ROUNDS}` : "" })));
console.log(`Correct: ${results.reduce((sum, { right }) => sum + right, 0)} of ${questions.length * ROUNDS}. With the correct source: ${results.reduce((sum, { sourced }) => sum + sourced, 0)} of ${withSource}.`);
