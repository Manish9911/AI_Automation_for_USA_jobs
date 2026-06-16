import { GoogleGenAI } from "@google/genai";
import readline from "readline";
import { config as loadEnv } from "dotenv";

loadEnv();

if (!process.env.GEMINI_API_KEY) {
  console.error("GEMINI_API_KEY is not set. Add it to .env or your environment.");
  process.exit(1);
}

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
});

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

console.log("Gemini CLI ready. Type something:");

rl.on("line", async (input) => {
  try {
    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: input,
    });

    console.log(response.text);
  } catch (err) {
    console.error("Error:", err.message);
  }
});
