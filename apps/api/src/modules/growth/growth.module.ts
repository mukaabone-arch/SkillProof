import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ActivationNudgesService } from './activation-nudges.service';
import { ActivationNudgeJob } from './activation-nudges.job';
import { GrowthAdminController, GrowthPublicController } from './growth.controllers';

@Module({
  imports: [AuthModule, NotificationsModule],
  controllers: [GrowthAdminController, GrowthPublicController],
  providers: [ActivationNudgesService, ActivationNudgeJob],
})
export class GrowthModule {}
