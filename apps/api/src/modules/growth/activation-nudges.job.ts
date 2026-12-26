import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ActivationNudgesService, nudgesEnabled } from './activation-nudges.service';

/**
 * Daily at 10:30 India time. Off unless the API's environment has
 * ACTIVATION_NUDGES=on; until then an admin sends batches from the Growth
 * page's "Send now" button.
 */
@Injectable()
export class ActivationNudgeJob {
  private readonly logger = new Logger(ActivationNudgeJob.name);

  constructor(private readonly nudges: ActivationNudgesService) {}

  @Cron('30 10 * * *', { timeZone: 'Asia/Kolkata' })
  async run(): Promise<void> {
    if (!nudgesEnabled()) return;
    try {
      await this.nudges.run();
    } catch {
      this.logger.error('Activation nudge run failed');
    }
  }
}
