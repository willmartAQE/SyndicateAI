// Terminale nativo VS Code legato alla sandbox del core (Fase 2, affondo 2.5b).
//
// `vscode.window.createTerminal` con un `Pseudoterminal`: la UI è il terminale
// nativo di VS Code, ma ogni comando è eseguito dalla **sandbox del core**
// (`run_terminal_command`) — whitelist/blocklist, confinamento al project root e
// timeout restano autoritativi (spec §4/§5.2). Niente PTY reale: modello
// "riga → esecuzione → output", come il pannello sandbox esistente.
//
// L'host risolve il project root e inoltra l'invocazione al core; la webview non
// è coinvolta. Input a ECO LOCALE: il backspace/ctrl+c sono gestiti qui.

import * as vscode from 'vscode';

/** Esito di un comando della sandbox (sottoinsieme di `CommandOutputResult`). */
export interface SandboxCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  durationMs: number;
}

/** Esegue un comando nella sandbox; l'host risolve projectRoot/workingDir. */
export type RunSandboxCommand = (command: string) => Promise<SandboxCommandResult>;

const PROMPT = 'syndicate> ';

/** Pseudoterminale line-buffered: accumula l'input e, su Invio, esegue il comando. */
export class SyndicatePseudoterminal implements vscode.Pseudoterminal {
  private readonly writeEmitter = new vscode.EventEmitter<string>();
  private readonly closeEmitter = new vscode.EventEmitter<number>();

  readonly onDidWrite: vscode.Event<string> = this.writeEmitter.event;
  readonly onDidClose: vscode.Event<number> = this.closeEmitter.event;

  private buffer = '';
  private busy = false;

  constructor(
    private readonly title: string,
    private readonly runCommand: RunSandboxCommand
  ) {}

  open(): void {
    this.write(`${this.title}\r\n`);
    this.write('Sandbox del progetto — comandi whitelistati. Digita un comando e premi Invio.\r\n\r\n');
    this.writePrompt();
  }

  close(): void {
    this.writeEmitter.dispose();
    this.closeEmitter.dispose();
  }

  handleInput(data: string): void {
    if (this.busy) {
      return;
    }
    for (let i = 0; i < data.length; i += 1) {
      const ch = data[i];
      if (ch === '\r' || ch === '\n') {
        this.write('\r\n');
        const line = this.buffer;
        this.buffer = '';
        void this.submit(line);
        return; // eventuali caratteri residui arrivano in una chiamata successiva
      }
      if (ch === '\x7f' || ch === '\b') {
        if (this.buffer.length > 0) {
          this.buffer = this.buffer.slice(0, -1);
          this.write('\b \b');
        }
      } else if (ch === '\x03') {
        // Ctrl+C: annulla la riga corrente.
        this.buffer = '';
        this.write('^C\r\n');
        this.writePrompt();
      } else if (ch === '\x1b') {
        // Sequenza di escape (frecce, ecc.): ignorata in questa modalità line-buffered.
        return;
      } else {
        this.buffer += ch;
        this.write(ch);
      }
    }
  }

  private async submit(raw: string): Promise<void> {
    const command = raw.trim();
    if (!command) {
      this.writePrompt();
      return;
    }
    this.busy = true;
    try {
      const result = await this.runCommand(command);
      const stdout = toCrlf(result.stdout);
      const stderr = toCrlf(result.stderr);
      if (stdout) {
        this.write(stdout);
      }
      if (stderr) {
        this.write(`\x1b[31m${stderr}\x1b[0m`);
      }
      const color = result.exitCode === 0 ? '\x1b[32m' : '\x1b[31m';
      this.write(`${color}[exit ${result.exitCode}]\x1b[0m (${result.durationMs} ms)\r\n`);
    } catch (error) {
      this.write(`\x1b[31m${error instanceof Error ? error.message : String(error)}\x1b[0m\r\n`);
    } finally {
      this.busy = false;
      this.writePrompt();
    }
  }

  private writePrompt(): void {
    this.write(PROMPT);
  }

  private write(text: string): void {
    this.writeEmitter.fire(text);
  }
}

/** Normalizza i fine-riga per il terminale (che richiede `\r\n`). */
function toCrlf(text: string): string {
  if (!text) {
    return '';
  }
  const normalized = text.replace(/\r?\n/g, '\r\n');
  return normalized.endsWith('\r\n') ? normalized : `${normalized}\r\n`;
}
