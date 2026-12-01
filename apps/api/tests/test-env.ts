/** 集成/单元测试共用的环境与运行时装配。 */
import { loadProjectEnv, type Env } from '@ktt/config';

export function testEnv(): Env {
  return loadProjectEnv({ NODE_ENV: 'test' });
}

export function testDatabaseUrl(env: Env = testEnv()): string {
  return env.DATABASE_URL;
}
