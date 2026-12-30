/**
 * A conversation in which the model can use tools: Anthropic's Messages API,
 * or an OpenAI-compatible chat endpoint. The caller runs the tools; here is
 * only the talking (`provider.ts` has the request itself, its key and its
 * errors).
 *
 * The history only grows, and what the model said goes back exactly as it
 * came - its thinking blocks too, which the service checks.
 */

import { AiError, ANTHROPIC_MODELS, anthropicBase, call, sseEvents, trimSlash, type AiConfig } from './provider';

export interface ChatTool {
  name: string;
  description: string;
  parameters: object;
}

export interface ToolCall {
  id: string;
  name: string;
  /** What the model gave; undefined when it was not JSON. Not checked here. */
  args: unknown;
}

export interface ToolResult {
  id: string;
  text: string;
  isError: boolean;
}

export interface Turn {
  text: string;
  calls: ToolCall[];
}

type Block = Record<string, unknown> & { type: string };

const MAX_TOKENS = 16000;

function parsed(text: string): unknown {
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export class Chat {
  /** The messages as the service takes them, for its next turn. */
  readonly messages: unknown[] = [];
  private readonly cfg: AiConfig;
  private readonly system: string;
  private readonly tools: readonly ChatTool[];
  /** A model server of one's own is asked to think little before it speaks: there the thinking is a good part of the wait. */
  private brief: boolean;

  constructor(cfg: AiConfig, system: string, tools: readonly ChatTool[]) {
    this.cfg = cfg;
    this.system = system;
    this.tools = tools;
    this.brief = cfg.kind === 'openai' && !/(openai\.com|openrouter\.ai)(\/|$)/.test(cfg.baseUrl);
    if (cfg.kind === 'openai') this.messages.push({ role: 'system', content: system });
  }

  say(text: string): void {
    this.messages.push({ role: 'user', content: text });
  }

  /** The answers to every call of the last turn, together. */
  results(list: readonly ToolResult[]): void {
    if (this.cfg.kind === 'anthropic')
      this.messages.push({ role: 'user', content: list.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.text, ...(r.isError ? { is_error: true } : {}) })) });
    else for (const r of list) this.messages.push({ role: 'tool', tool_call_id: r.id, content: r.text });
  }

  /** The request body of the next turn: exactly what leaves this computer. */
  body(): Record<string, unknown> {
    const { cfg } = this;
    if (cfg.kind === 'anthropic')
      return {
        model: cfg.model,
        max_tokens: MAX_TOKENS,
        stream: true,
        output_config: { effort: 'medium' },
        ...(ANTHROPIC_MODELS.includes(cfg.model) ? { fallbacks: 'default' } : {}),
        cache_control: { type: 'ephemeral' },
        system: this.system,
        tools: this.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })),
        messages: this.messages,
      };
    return { model: cfg.model, stream: true, max_tokens: MAX_TOKENS, ...(this.brief ? { reasoning_effort: 'low' } : {}), tools: this.tools.map((t) => ({ type: 'function', function: t })), messages: this.messages };
  }

  /** The model's next turn: what it says and the tools it asks for. `onHeard`: something of it came, so it no longer waits for its place. */
  async turn(onText: (piece: string) => void, signal?: AbortSignal, onHeard: () => void = () => {}): Promise<Turn> {
    const { cfg } = this;
    if (!cfg.baseUrl.trim() || !cfg.model.trim()) throw new AiError('config');
    const url = cfg.kind === 'anthropic' ? `${anthropicBase(cfg.baseUrl)}/v1/messages` : `${trimSlash(cfg.baseUrl)}/chat/completions`;
    const send = () => call(cfg, url, { method: 'POST', body: JSON.stringify(this.body()), signal });
    const res = await send().catch((e: unknown) => {
      // A server that does not know the wish to think little: asked again without it.
      if (!this.brief || !(e instanceof AiError) || (e.values.status !== '400' && e.values.status !== '422')) throw e;
      this.brief = false;
      return send();
    });
    if (!res.body) throw new AiError('empty');
    return cfg.kind === 'anthropic' ? this.readAnthropic(res.body, onText, onHeard) : this.readOpenAi(res.body, onText, onHeard);
  }

  private async readAnthropic(body: ReadableStream<Uint8Array>, onText: (piece: string) => void, onHeard: () => void): Promise<Turn> {
    const blocks: Block[] = [];
    const inputs = new Map<number, string>();
    let stop = '';
    let ended = false;
    for await (const { event, data } of sseEvents(body)) {
      const j = parsed(data) as Record<string, unknown> | undefined;
      if (!j) continue;
      const i = j.index as number;
      if (typeof i === 'number') onHeard();
      switch ((j.type as string) ?? event) {
        case 'content_block_start':
          blocks[i] = { ...(j.content_block as Block) };
          break;
        case 'content_block_delta': {
          const d = j.delta as Block;
          const b = blocks[i];
          if (!b) break;
          if (d.type === 'text_delta') {
            b.text = ((b.text as string) ?? '') + d.text;
            onText(d.text as string);
          } else if (d.type === 'input_json_delta') inputs.set(i, (inputs.get(i) ?? '') + d.partial_json);
          else if (d.type === 'thinking_delta') b.thinking = ((b.thinking as string) ?? '') + d.thinking;
          else if (d.type === 'signature_delta') b.signature = d.signature;
          break;
        }
        case 'message_delta':
          stop = ((j.delta as Block)?.stop_reason as string) ?? stop;
          break;
        case 'message_stop':
          ended = true;
          break;
        case 'error':
          throw new AiError('stream', { detail: String((j.error as { message?: string })?.message ?? '') });
      }
    }
    if (stop === 'refusal') throw new AiError('refusal');
    // Cut off half way: none of its calls may run.
    if (!ended || stop === 'max_tokens' || stop === 'schema_enforcement_failed') throw new AiError('stream', { detail: stop });
    const calls: ToolCall[] = [];
    const said = blocks.filter((b) => !!b);
    blocks.forEach((b, i) => {
      if (b.type !== 'tool_use') return;
      const args = parsed(inputs.get(i) ?? '');
      // The service wants an object back even where the model's was broken.
      b.input = args && typeof args === 'object' ? args : {};
      if (stop === 'tool_use') calls.push({ id: String(b.id), name: String(b.name), args });
    });
    if (!said.length) throw new AiError('empty');
    this.messages.push({ role: 'assistant', content: said });
    return {
      text: said
        .filter((b) => b.type === 'text')
        .map((b) => b.text as string)
        .join(''),
      calls,
    };
  }

  private async readOpenAi(body: ReadableStream<Uint8Array>, onText: (piece: string) => void, onHeard: () => void): Promise<Turn> {
    let text = '';
    let stop = '';
    const tools: { id: string; name: string; args: string }[] = [];
    for await (const { data } of sseEvents(body)) {
      if (data === '[DONE]') break;
      const j = parsed(data) as
        | {
            error?: { message?: string } | string;
            choices?: { delta?: { content?: string; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] }; finish_reason?: string }[];
          }
        | undefined;
      if (!j) continue;
      if (j.error) throw new AiError('stream', { detail: typeof j.error === 'string' ? j.error : String(j.error.message ?? '') });
      const c = j.choices?.[0];
      if (c?.delta && Object.entries(c.delta).some(([k, v]) => k !== 'role' && !!v)) onHeard();
      if (c?.delta?.content) {
        text += c.delta.content;
        onText(c.delta.content);
      }
      for (const x of c?.delta?.tool_calls ?? []) {
        // Some servers leave the index out and send each call whole.
        const i = x.index ?? (x.id ? tools.length : Math.max(0, tools.length - 1));
        const at = (tools[i] ??= { id: '', name: '', args: '' });
        if (x.id) at.id = x.id;
        if (x.function?.name) at.name += x.function.name;
        if (x.function?.arguments) at.args += x.function.arguments;
      }
      if (c?.finish_reason) stop = c.finish_reason;
    }
    if (stop === 'content_filter') throw new AiError('refusal');
    if (!stop || stop === 'length') throw new AiError('stream', { detail: stop });
    const list = tools.filter((x) => x?.name).map((x, i) => ({ ...x, id: x.id || `call_${this.messages.length}_${i}` }));
    if (!text.trim() && !list.length) throw new AiError('empty');
    const calls = list.map((x) => ({ id: x.id, name: x.name, args: parsed(x.args) }));
    this.messages.push({
      role: 'assistant',
      content: text,
      ...(list.length ? { tool_calls: list.map((x, i) => ({ id: x.id, type: 'function', function: { name: x.name, arguments: calls[i].args === undefined ? '{}' : x.args || '{}' } })) } : {}),
    });
    return { text, calls };
  }
}
