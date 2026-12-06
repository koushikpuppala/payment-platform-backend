import { Global, Module } from '@nestjs/common'
import { Clock } from './clock.js'

/** Makes the `Clock` available everywhere, so a test can replace the one provider. */
@Global()
@Module({ providers: [Clock], exports: [Clock] })
export class ClockModule {}
