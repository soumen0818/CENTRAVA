import { Injectable, type OnApplicationShutdown } from "@nestjs/common";

type ShutdownTask = () => void | Promise<void>;

/**
 * Resources created outside the Nest container (metrics server, tracing SDK) register their
 * cleanup here. Nest runs it on SIGTERM/SIGINT because `enableShutdownHooks()` is on.
 */
@Injectable()
export class ShutdownRegistry implements OnApplicationShutdown {
  private readonly tasks: ShutdownTask[] = [];

  add(task: ShutdownTask): void {
    this.tasks.push(task);
  }

  async onApplicationShutdown(): Promise<void> {
    for (const task of [...this.tasks].reverse()) {
      await task();
    }
  }
}
