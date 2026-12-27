import { InvalidArgumentError, Option } from 'commander';
import { ToolCallResult, ToolManifestItem } from '../api/mcp-client.js';
import { CliError, ExitCode } from '../output/exit-codes.js';
import { printProgress } from '../output/output.js';
import { terminalIo } from './confirm.js';
import { CommandContext } from './context.js';
import { invokeTool } from './invoke.js';

export const GET_TASK = 'get_task';

const ACTIVE_STATUSES: ReadonlySet<string> = new Set(['queued', 'running', 'creating']);
const SUCCESS_STATUSES: ReadonlySet<string> = new Set(['completed', 'created']);

const PENDING_STATUS = 'PROCESSING';

const MAX_TRANSIENT_FAILURES = 3;
const MAX_POLL_ROUNDS = 30;
const POLL_PAUSE_MS = 1_000;

export interface TaskView {
    id: string;
    status: string;
    statusLabel?: string;
    progress?: { step?: number; toolName?: string | null; text?: string | null } | null;
    failureReason?: string | null;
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
): Promise<{ result: ToolCallResult; task: TaskView }> {
    const interruption: Interruption = deps.interruption();
    let lastLine = '';
    let failures = 0;
    try {
        for (;;) {
            const result: ToolCallResult | undefined = await invokeTool(ctx, tool, args, false, terminalIo(), interruption.abort).then(
                (value: ToolCallResult) => ((failures = 0), value),
                (error: unknown) => {
                    if (interrupted(error, interruption)) throw stoppedWatching(String(args.taskId ?? ''));
                    if (!isTransient(error) || ++failures > MAX_TRANSIENT_FAILURES) throw error;
                    printProgress(`Falha temporária ao ler a tarefa (${(error as Error).message}); tentando de novo.`, ctx.output);
                    return undefined;
                }
            );
            const task: TaskView | undefined = result ? taskOf(result) : undefined;
            if (result && task) {
                const line: string = progressLine(task);
                if (line !== lastLine) printProgress(line, ctx.output);
                lastLine = line;
                if (!ACTIVE_STATUSES.has(task.status.toLowerCase())) return { result, task };
            }
            if (!interruption.stopped) await deps.sleep(intervalSeconds * 1000, interruption);
            if (interruption.stopped) throw stoppedWatching(String(args.taskId ?? ''));
        }
    } finally {
        interruption.dispose();
    }
}

export function taskFailure(task: TaskView): CliError | undefined {
    const status: string = task.status.toLowerCase();
    if (SUCCESS_STATUSES.has(status)) return undefined;
    const label: string = task.statusLabel ?? task.status;
    const reason: string = task.failureReason ? `: ${task.failureReason.replace(/\.+$/, '')}` : '';
    const hint: string = status === 'paused' ? ` Retome com: zoppy tasks resume ${task.id}` : '';
    return new CliError(`A tarefa parou com status "${label}"${reason}.${hint}`, ExitCode.Generic, {
        taskId: task.id,
        status: task.status
    });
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
): Promise<ToolCallResult> {
    let result: ToolCallResult = first;
    if (!result.poll) return result;
    const interruption: Interruption = deps.interruption();
    let failures = 0;
    try {
        for (let round = 0; result.poll; round += 1) {
            const directive: NonNullable<ToolCallResult['poll']> = result.poll;
            if (round >= MAX_POLL_ROUNDS) {
                throw new CliError('O resultado ainda não ficou pronto. Repita o poll mais tarde.', ExitCode.Transient, {
                    poll: directive
                });
            }
            printProgress(`Aguardando o resultado (${String(directive.arguments.job ?? directive.tool)})...`, ctx.output);
            await deps.sleep(POLL_PAUSE_MS, interruption);
            if (interruption.stopped) throw stoppedPolling(directive);
            const tool: ToolManifestItem = (await ctx.manifest.lookup((item: ToolManifestItem) => item.name === directive.tool)) ?? {
                name: directive.tool,
                domain: 'jobs',
                cliPath: 'jobs.poll',
                effect: 'read',
                description: '',
                inputSchema: {}
            };
            try {
                result = await invokeTool(ctx, tool, directive.arguments, false, terminalIo(), interruption.abort);
                failures = 0;
            } catch (error) {
                if (interrupted(error, interruption)) throw stoppedPolling(directive);
                if (!isTransient(error) || ++failures > MAX_TRANSIENT_FAILURES) throw error;
                printProgress(`Falha temporária no poll (${(error as Error).message}); tentando de novo.`, ctx.output);
            }
            if (interruption.stopped && result.poll) throw stoppedPolling(result.poll);
        }
        return result;
    } finally {
        interruption.dispose();
    }
}

export function pendingWrite(tool: ToolManifestItem, result: ToolCallResult): CliError | undefined {
    if (tool.effect === 'read' || result.poll) return undefined;
    const data = result.data as { status?: unknown; message?: unknown; nextStep?: unknown } | null | undefined;
    if (data?.status !== PENDING_STATUS || typeof data.nextStep !== 'string') return undefined;
    const message: string = typeof data.message === 'string' ? `${data.message} ` : '';
    return new CliError(`${message}${data.nextStep}`, ExitCode.Pending);
}

function stoppedPolling(directive: NonNullable<ToolCallResult['poll']>): CliError {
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
