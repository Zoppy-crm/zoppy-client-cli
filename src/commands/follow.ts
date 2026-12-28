import { InvalidArgumentError, Option } from 'commander';
import { recordOf } from '../api/http.js';
import { PollDirective, ToolCallResult, ToolManifestItem } from '../api/mcp-client.js';
import { CliError, ExitCode } from '../output/exit-codes.js';
import { toTerminalJson } from '../output/json.js';
import { printProgress } from '../output/output.js';
import { terminalIo } from './confirm.js';
import { CommandContext } from './context.js';
import { invokeTool } from './invoke.js';
import { PROCESSING_STATUS } from './pending.js';

export const GET_TASK = 'get_task';
export const POLL = 'poll';

const FAILED_STATUS = 'FAILED';

const ACTIVE_STATUSES: ReadonlySet<string> = new Set(['queued', 'running', 'creating']);
const SUCCESS_STATUSES: ReadonlySet<string> = new Set(['completed', 'created']);

const MAX_TRANSIENT_FAILURES = 3;
const MAX_POLL_ROUNDS = 30;
const POLL_PAUSE_MS = 1_000;

export interface TaskQuestion {
    text: string;
    options: string[];
}

export interface TaskView {
    id: string;
    status: string;
    statusLabel?: string;
    progress?: { step?: number; toolName?: string | null; text?: string | null } | null;
    failureReason?: string | null;
    question?: TaskQuestion | null;
}

interface AsyncOperation {
    status?: unknown;
    requestId?: unknown;
    reason?: unknown;
}

interface TaskReading {
    result: ToolCallResult;
    task: TaskView;
}

export interface FollowDeps {
    sleep: (ms: number, interruption: Interruption) => Promise<void>;
    interruption: () => Interruption;
}

export interface Interruption {
    readonly stopped: boolean;
    readonly signal: Promise<void>;
    readonly abort: AbortSignal;
    dispose(): void;
}

export function interrupted(error: unknown, interruption: Interruption): boolean {
    return interruption.stopped || (error instanceof CliError && error.exitCode === ExitCode.Interrupted);
}

export const defaultFollowDeps: FollowDeps = {
    sleep: async (ms: number, interruption: Interruption): Promise<void> => {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([new Promise<void>((resolve: () => void) => (timer = setTimeout(resolve, ms))), interruption.signal]);
        clearTimeout(timer);
    },
    interruption: (): Interruption => {
        let stopped = false;
        let resolveSignal: () => void = () => undefined;
        const signal: Promise<void> = new Promise<void>((resolve: () => void) => (resolveSignal = resolve));
        const controller: AbortController = new AbortController();
        const onSigint = (): void => {
            stopped = true;
            resolveSignal();
            controller.abort();
        };
        process.once('SIGINT', onSigint);
        return {
            get stopped(): boolean {
                return stopped;
            },
            signal,
            abort: controller.signal,
            dispose: (): void => void process.removeListener('SIGINT', onSigint)
        };
    }
};

export function watchOptions(): Option[] {
    return [
        new Option('--watch', 'acompanha até a tarefa terminar: progresso no stderr, resultado final no stdout'),
        new Option('--interval <segundos>', 'intervalo entre leituras no --watch (mínimo 1)').default(3).argParser(intervalSeconds)
    ];
}

function intervalSeconds(value: string): number {
    const parsed: number = Number(value);
    if (!Number.isFinite(parsed) || parsed < 1) throw new InvalidArgumentError('esperado um número de segundos, mínimo 1.');
    return parsed;
}

export async function watchTask(
    ctx: CommandContext,
    tool: ToolManifestItem,
    args: Record<string, unknown>,
    intervalSeconds: number,
    deps: FollowDeps = defaultFollowDeps
): Promise<{ result: ToolCallResult; task: TaskView; stopped: boolean }> {
    const interruption: Interruption = deps.interruption();
    let lastLine = '';
    let failures = 0;
    try {
        for (;;) {
            const reading: TaskReading | undefined = await readTask(ctx, tool, args, interruption.abort).then(
                (value: TaskReading) => ((failures = 0), value),
                (error: unknown) => {
                    if (interrupted(error, interruption)) throw stoppedWatching(String(args.taskId ?? ''));
                    if (!isTransient(error) || ++failures > MAX_TRANSIENT_FAILURES) throw error;
                    printProgress(`Falha temporária ao ler a tarefa (${(error as Error).message}); tentando de novo.`, ctx.output);
                    return undefined;
                }
            );
            if (reading) {
                const { result, task }: TaskReading = reading;
                const line: string = progressLine(task);
                if (line !== lastLine) printProgress(line, ctx.output);
                lastLine = line;
                if (!ACTIVE_STATUSES.has(task.status.toLowerCase())) return { result, task, stopped: interruption.stopped };
            }
            if (!interruption.stopped) await deps.sleep(intervalSeconds * 1000, interruption);
            if (interruption.stopped) throw stoppedWatching(String(args.taskId ?? ''));
        }
    } finally {
        interruption.dispose();
    }
}

async function readTask(
    ctx: CommandContext,
    tool: ToolManifestItem,
    args: Record<string, unknown>,
    signal: AbortSignal
): Promise<TaskReading> {
    const result: ToolCallResult = await invokeTool(ctx, tool, args, false, terminalIo(), signal);
    const task: TaskView | undefined = taskOf(result);
    if (!task) throw new CliError('A resposta veio sem a tarefa.', ExitCode.Transient);
    return { result, task };
}

export function taskFailure(task: TaskView): CliError | undefined {
    const status: string = task.status.toLowerCase();
    if (SUCCESS_STATUSES.has(status)) return undefined;
    const details: Record<string, unknown> = { taskId: task.id, status: task.status };
    if (task.question) return new CliError(questionMessage(task.id, task.question), ExitCode.Generic, details);
    const label: string = task.statusLabel ?? task.status;
    const reason: string = task.failureReason ? `: ${task.failureReason.replace(/\.+$/, '')}` : '';
    const hint: string = status === 'paused' ? ` Retome com: zoppy tasks resume ${task.id}` : '';
    return new CliError(`A tarefa parou com status "${label}"${reason}.${hint}`, ExitCode.Generic, details);
}

function questionMessage(taskId: string, question: TaskQuestion): string {
    const options: string[] = question.options.map((option: string) => `- ${toTerminalJson(option)}`);
    return [
        `A tarefa espera a sua resposta: ${toTerminalJson(question.text)}`,
        ...(options.length > 0 ? ['Opções:', ...options] : []),
        `Responda com: zoppy tasks resume ${taskId} --answer "<sua resposta>"`
    ].join('\n');
}

function stoppedWatching(taskId: string): CliError {
    return new CliError(
        `Parou de acompanhar; a tarefa continua no servidor. Pausar: zoppy tasks pause ${taskId} · cancelar: zoppy tasks cancel ${taskId}`,
        ExitCode.Interrupted,
        { taskId }
    );
}

export function taskOf(result: ToolCallResult): TaskView | undefined {
    const task: unknown = (result.data as { task?: unknown } | null | undefined)?.task;
    if (typeof task !== 'object' || task === null || typeof (task as TaskView).status !== 'string') return undefined;
    return task as TaskView;
}

export function progressLine(task: TaskView): string {
    const parts: string[] = [`tarefa ${task.id.slice(0, 8)}: ${task.statusLabel ?? task.status}`];
    const progress: TaskView['progress'] = task.progress;
    if (progress && (progress.step !== undefined || progress.text)) {
        const step: string = progress.step !== undefined ? `passo ${progress.step}` : 'passo';
        parts.push(`${step}: ${progress.text ?? progress.toolName ?? ''}`.trim());
    }
    return parts.join(' · ');
}

export async function followPoll(
    ctx: CommandContext,
    first: ToolCallResult,
    deps: FollowDeps = defaultFollowDeps
): Promise<{ result: ToolCallResult; stopped: boolean }> {
    if (!first.poll) return { result: first, stopped: false };
    await requireReadPoll(ctx, first.poll);
    return pollUntilDone(ctx, first.poll, true, deps);
}

export async function pollNow(
    ctx: CommandContext,
    args: Record<string, unknown>,
    deps: FollowDeps = defaultFollowDeps
): Promise<{ result: ToolCallResult; stopped: boolean }> {
    return pollUntilDone(ctx, { tool: POLL, arguments: args }, false, deps);
}

async function pollUntilDone(
    ctx: CommandContext,
    start: PollDirective,
    pauseFirst: boolean,
    deps: FollowDeps
): Promise<{ result: ToolCallResult; stopped: boolean }> {
    const interruption: Interruption = deps.interruption();
    let current: PollDirective = start;
    let failures = 0;
    try {
        for (let round = 0; round < MAX_POLL_ROUNDS; round += 1) {
            if (round > 0 || pauseFirst) await pauseBeforePoll(ctx, current, interruption, deps);
            try {
                const result: ToolCallResult = await invokeTool(
                    ctx,
                    pollTool(current),
                    current.arguments,
                    false,
                    terminalIo(),
                    interruption.abort
                );
                const next: PollDirective | undefined = nextDirective(result, current);
                if (!next) return { result, stopped: interruption.stopped };
                await requireReadPoll(ctx, next);
                current = next;
                failures = 0;
            } catch (error) {
                if (interrupted(error, interruption)) throw stoppedPolling(current);
                if (!isTransient(error) || ++failures > MAX_TRANSIENT_FAILURES) throw error;
                if (round < MAX_POLL_ROUNDS - 1) {
                    printProgress(`Falha temporária no poll (${(error as Error).message}); tentando de novo.`, ctx.output);
                }
            }
            if (interruption.stopped) throw stoppedPolling(current);
        }
        throw new CliError('O resultado ainda não ficou pronto. Repita o poll mais tarde.', ExitCode.Transient, { poll: current });
    } finally {
        interruption.dispose();
    }
}

async function pauseBeforePoll(ctx: CommandContext, directive: PollDirective, interruption: Interruption, deps: FollowDeps): Promise<void> {
    printProgress(`Aguardando o resultado (${String(directive.arguments.job ?? directive.tool)})...`, ctx.output);
    await deps.sleep(POLL_PAUSE_MS, interruption);
    if (interruption.stopped) throw stoppedPolling(directive);
}

async function requireReadPoll(ctx: CommandContext, directive: PollDirective): Promise<void> {
    const { tool: name, arguments: args }: Record<string, unknown> = recordOf(directive);
    if (typeof args === 'object' && args !== null && (name === POLL || (await isReadTool(ctx, name)))) return;
    throw new CliError(
        `A resposta pede para acompanhar com ${toTerminalJson(name)}, que a CLI não reconhece como consulta e por isso não chamou. O trabalho pode continuar no servidor. Confira o estado atual antes de repetir o comando.`,
        ExitCode.Pending,
        { poll: directive }
    );
}

async function isReadTool(ctx: CommandContext, name: unknown): Promise<boolean> {
    const tool: ToolManifestItem | undefined = await ctx.manifest
        .lookup((item: ToolManifestItem) => item.name === name)
        .catch(() => undefined);
    return tool?.effect === 'read';
}

function pollTool(directive: PollDirective): ToolManifestItem {
    return { name: directive.tool, domain: 'jobs', cliPath: 'jobs.poll', effect: 'read', description: '', inputSchema: {} };
}

function nextDirective(result: ToolCallResult, current: PollDirective): PollDirective | undefined {
    if (result.poll) return result.poll;
    return operationOf(result).status === PROCESSING_STATUS ? current : undefined;
}

export function operationFailure(result: ToolCallResult): CliError | undefined {
    const { status, requestId, reason }: AsyncOperation = operationOf(result);
    if (status !== FAILED_STATUS || typeof requestId !== 'string' || !requestId) return undefined;
    const cause: string = typeof reason === 'string' && reason ? `: ${reason.replace(/\.+$/, '')}` : '';
    return new CliError(`A operação falhou no servidor${cause}.`, ExitCode.Generic, { requestId, status, reason });
}

function operationOf(result: ToolCallResult): AsyncOperation {
    return (result.data ?? {}) as AsyncOperation;
}

export function stoppedWithResult(): CliError {
    return new CliError('Interrompido quando o resultado final já tinha chegado; ele está na saída.', ExitCode.Interrupted);
}

function stoppedPolling(directive: PollDirective): CliError {
    const args: string = Object.entries(directive.arguments)
        .map(([key, value]: [string, unknown]) => `--arg ${key}=${String(value)}`)
        .join(' ');
    return new CliError(
        `Parou de esperar; o trabalho continua no servidor. Para buscar o resultado: zoppy call ${directive.tool} ${args}`,
        ExitCode.Interrupted,
        { poll: directive }
    );
}

function isTransient(error: unknown): boolean {
    return error instanceof CliError && error.exitCode === ExitCode.Transient;
}
