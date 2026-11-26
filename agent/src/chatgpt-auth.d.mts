export type AuthOptions = {
  home?: string;
  fetch?: (url: string, init?: any) => Promise<Response>;
  signal?: AbortSignal;
};
export type ChatGptAccount = { connected: boolean; email?: string };
export function authHome(env?: NodeJS.ProcessEnv): string;
export function chatGptAccount(home?: string): ChatGptAccount;
export function loginChatGpt(options: AuthOptions & { openExternal: (url: string) => Promise<unknown>; timeoutMs?: number; callbackMessage?: string; callbackError?: string }): Promise<ChatGptAccount>;
export function logoutChatGpt(home?: string): Promise<void>;
export function chatGptToken(options?: AuthOptions): Promise<string>;
export function chatGptModels(options?: AuthOptions): Promise<{ id: string; label: string }[]>;
export function chatGptResponse(options: AuthOptions & { timeoutMs?: number; model?: string; input: unknown[]; instructions?: string; format?: unknown }): Promise<string>;
