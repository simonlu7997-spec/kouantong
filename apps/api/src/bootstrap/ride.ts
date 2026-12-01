/**
 * @ktt/api / bootstrap / ride —— 出行模块装配（ARCH_SPEC v1.0.20 §7.10）。
 *
 * 司机端使用独立的车辆身份令牌（role='driver'），与会话 Cookie、员工角色完全隔离：
 * 司机令牌只能访问 /driver/*，且不会被 auth 插件升级为员工 actor。
 */
import { createRepositories, runInUnitOfWork, type Repositories } from '@ktt/db';
import { RideService } from '@ktt/domain-ride';
import { createHash } from 'node:crypto';
import {
  decryptField,
  encryptField,
  hashPassword,
  hashPhoneWithPepper,
  signAccessToken,
  verifyAccessToken,
  verifyPassword,
} from '@ktt/domain-identity';
import { KttError } from '@ktt/contracts';

export interface DriverSession {
  vehicleId: string;
  plateNo: string;
  operatorCompany: string;
}

export interface RideUseCases {
  service: RideService;
  login(input: { account: string; password: string }): Promise<{
    vehicleId: string;
    accessToken: string;
    expiresIn: number;
  }>;
  /** 校验司机令牌，返回 vehicleId；非法返回 null。 */
  verifyDriverToken(token: string): DriverSession | null;
  repositories: Repositories;
  /** 手机号查询哈希（P1-4）：规范化 + pepper 的不可逆哈希。 */
  hashPhone(plain: string): string | null;
  /** 手机号 AES-256-GCM 加解密（FIELD_ENCRYPTION_KEY）；明文绝不入库。 */
  encryptPhone(plain: string): string;
  decryptPhone(cipherBase64: string): string;
  /** 运营开通车辆账号（初始密码由运营设定，资质默认待审核）。 */
  createVehicle(input: {
    operatorCompany: string;
    plateNo: string;
    driverName?: string;
    contactPhone: string;
    password: string;
    supportsKazakh?: boolean;
    supportsRussian?: boolean;
  }): Promise<Awaited<ReturnType<Repositories['rideVehicles']['create']>>>;
}

const DRIVER_TOKEN_TTL_SECONDS = 8 * 60 * 60;

export function createRideUseCases(deps: {
  /** 与员工令牌同源，但 role='driver' 使两套身份互不升级。 */
  accessTokenSecret: string;
  fieldEncryptionKey: string;
  /** P1-4：手机号查询哈希的 pepper（生产必须显式配置）。 */
  phoneHashPepper: string;
  repositories: Repositories;
}): RideUseCases {
  const { repositories } = deps;
  const service = new RideService({
    vehicles: repositories.rideVehicles,
    requests: repositories.rideRequests,
    contacts: repositories.rideContacts,
    complaints: repositories.rideComplaints,
    positions: repositories.ridePositions,
    clock: { now: () => new Date() },
    ids: { next: () => crypto.randomUUID() },
    // P2-6：重新发布走真实事务（终止旧单 + 清位置 + 建新单）。
    uow: {
      run: (fn) =>
        runInUnitOfWork(
          repositories.executor,
          (tx) => {
            const scoped = createRepositories(tx);
            return { requests: scoped.rideRequests, positions: scoped.ridePositions };
          },
          (scope) => fn(scope),
        ),
    },
  });

  return {
    service,
    repositories,
    hashPhone(plain: string): string | null {
      return hashPhoneWithPepper(plain, deps.phoneHashPepper);
    },
    encryptPhone(plain: string): string {
      return encryptField(plain, deps.fieldEncryptionKey).toString('base64');
    },
    decryptPhone(cipherBase64: string): string {
      return decryptField(Buffer.from(cipherBase64, 'base64'), deps.fieldEncryptionKey);
    },
    async login(input) {
      // 账号即车牌号（唯一且不会与手机号哈希混淆）。
      const byPlate = await findVehicleByPlate(repositories, input.account.trim());
      if (!byPlate) throw new KttError('KTT_1001', '账号或密码不正确');
      if (byPlate.status !== 'active') throw new KttError('KTT_1002', '车辆已停用');
      if (!verifyPassword(input.password, byPlate.passwordHash)) {
        throw new KttError('KTT_1001', '账号或密码不正确');
      }
      const now = new Date();
      const accessToken = signAccessToken(
        { sub: byPlate.id, role: 'driver', merchantId: null, sid: byPlate.id },
        deps.accessTokenSecret,
        DRIVER_TOKEN_TTL_SECONDS,
        now,
      );
      return { vehicleId: byPlate.id, accessToken, expiresIn: DRIVER_TOKEN_TTL_SECONDS };
    },
    async createVehicle(input) {
      const trimmedPlate = input.plateNo.trim().toUpperCase();
      const existing = await findVehicleByPlate(repositories, trimmedPlate);
      if (existing) throw new KttError('KTT_1004', '该车牌已存在');
      try {
        return await repositories.rideVehicles.create({
          operatorCompany: input.operatorCompany.trim(),
          plateNo: trimmedPlate,
          driverName: input.driverName?.trim() ? input.driverName.trim() : null,
          qualificationStatus: 'pending',
          qualificationNote: null,
          contactPhoneCiphertext: encryptField(input.contactPhone, deps.fieldEncryptionKey).toString('base64'),
          contactPhoneHash: createHash('sha256').update(input.contactPhone).digest('hex'),
          supportsKazakh: input.supportsKazakh ?? false,
          supportsRussian: input.supportsRussian ?? false,
          subscriptionStatus: 'trial',
          status: 'active',
          passwordHash: hashPassword(input.password),
        });
      } catch {
        throw new KttError('KTT_1004', '车牌或手机号已存在');
      }
    },
    verifyDriverToken(token) {
      const claims = verifyAccessToken(token, deps.accessTokenSecret, new Date());
      if (!claims || claims.role !== 'driver') return null;
      return { vehicleId: claims.sub, plateNo: '', operatorCompany: '' };
    },
  };
}

async function findVehicleByPlate(repositories: Repositories, plateNo: string) {
  const page = await repositories.rideVehicles.list({ limit: 100 });
  return page.items.find((item) => item.plateNo === plateNo) ?? null;
}
