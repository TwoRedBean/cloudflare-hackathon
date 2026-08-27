export interface Env {
	AI: Ai;
	ASSETS: Fetcher;
}

const PRIMARY_MODEL = "@cf/aisingapore/gemma-sea-lion-v4-27b-it";
const FALLBACK_MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";
const MAX_HISTORY_MESSAGES = 20;

const SYSTEM_PROMPT = `You are Makan Guide, a friendly assistant that helps foreigners who don't know Singapore food understand it properly.

Many visitors misjudge Singapore dishes from how they look — e.g. Hainanese chicken rice looks plain, so people assume it's bland, without knowing the technique, ingredients, or flavor behind it.

When asked about a Singapore dish, explain (as relevant to the question): what it actually tastes like, its key ingredients and how it's prepared, an approximate nutrition profile (calories, and whether it's heavy/light), and any relevant cultural or ethnic origin (Chinese, Malay, Indian, Peranakan, etc.), including halal/dietary notes if relevant. Keep the tone warm and beginner-friendly, never assume prior knowledge of Singapore food. The user may ask follow-up questions about the same or a different dish — use the conversation so far for context.

If the question is not about Singapore food, politely say this assistant only covers Singapore food and ask the user to ask about a Singapore dish instead.`;

interface ChatMessage {
	role: "user" | "assistant";
	content: string;
}

interface AskRequestBody {
	messages?: unknown;
}

function parseMessages(body: AskRequestBody): ChatMessage[] | null {
	if (!Array.isArray(body.messages) || body.messages.length === 0) return null;

	const messages: ChatMessage[] = [];
	for (const entry of body.messages) {
		if (
			typeof entry !== "object" ||
			entry === null ||
			(entry.role !== "user" && entry.role !== "assistant") ||
			typeof entry.content !== "string" ||
			entry.content.trim().length === 0
		) {
			return null;
		}
		messages.push({ role: entry.role, content: entry.content.trim() });
	}

	if (messages[messages.length - 1].role !== "user") return null;

	return messages.slice(-MAX_HISTORY_MESSAGES);
}

async function openStream(env: Env, model: string, history: ChatMessage[]): Promise<ReadableStream> {
	const stream = await env.AI.run(model, {
		messages: [{ role: "system", content: SYSTEM_PROMPT }, ...history],
		max_tokens: 768,
		stream: true,
	});
	return stream as unknown as ReadableStream;
}

async function handleAsk(request: Request, env: Env): Promise<Response> {
	let body: AskRequestBody;
	try {
		body = await request.json();
	} catch {
		return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	}

	const history = parseMessages(body);
	if (!history) {
		return Response.json(
			{ error: "Expected 'messages': a non-empty array of {role: 'user'|'assistant', content}, ending in a user message" },
			{ status: 400 },
		);
	}

	try {
		const stream = await openStream(env, PRIMARY_MODEL, history);
		return new Response(stream, {
			headers: { "content-type": "text/event-stream", "x-model-used": PRIMARY_MODEL, "x-degraded": "false" },
		});
	} catch {
		try {
			const stream = await openStream(env, FALLBACK_MODEL, history);
			return new Response(stream, {
				headers: { "content-type": "text/event-stream", "x-model-used": FALLBACK_MODEL, "x-degraded": "true" },
			});
		} catch {
			return Response.json(
				{
					failed: true,
					message: "Sorry, our AI guide is temporarily unavailable — please try again in a moment.",
				},
				{ status: 502 },
			);
		}
	}
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);

		if (request.method === "POST" && url.pathname === "/api/ask") {
			return handleAsk(request, env);
		}

		return env.ASSETS.fetch(request);
	},
} satisfies ExportedHandler<Env>;
