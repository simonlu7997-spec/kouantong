/**
 * @ktt/contracts / ride —— 出行信息撮合契约（ARCH_SPEC v1.0.20 §7.10）。
 *
 * 边界：不派单、不排序分配、不报价、不经手车费。
 * 隐私：列表接口不返回乘客手机号；位置仅在单有效期内可读。
 */
import { z } from 'zod';
import { isoDateTimeSchema, uuidSchema } from '../common/index.ts';

export const rideLocaleSchema = z.enum(['zh-CN', 'ru-RU', 'kk-KZ']);
export const rideStatusSchema = z.enum(['open', 'contacted', 'closed', 'cancelled', 'expired']);
export const rideQualificationSchema = z.enum(['pending', 'verified', 'revoked']);
export const rideVehicleStatusSchema = z.enum(['active', 'disabled']);
export const rideSubscriptionSchema = z.enum(['trial', 'active', 'inactive']);
export const rideComplaintStatusSchema = z.enum(['open', 'handling', 'resolved', 'rejected']);

/** 乘客发起叫车。 */
export const createRideRequestInputSchema = z.object({
  locale: rideLocaleSchema,
  originText: z.string().min(1).max(200),
  originLat: z.number().min(-90).max(90).optional(),
  originLng: z.number().min(-180).max(180).optional(),
  destinationText: z.string().min(1).max(200),
  /** 乘客在地图上确认的目的地坐标（GCJ-02）；仅当用户点了地图选点时才带。 */
  destinationLat: z.number().min(-90).max(90).optional(),
  destinationLng: z.number().min(-180).max(180).optional(),
  passengerCount: z.number().int().min(1).max(6).optional(),
  luggageNote: z.string().max(200).optional(),
  contactPhone: z.string().min(5).max(32).optional(),
});

export const rideRequestViewSchema = z.object({
  rideRequestId: uuidSchema,
  status: rideStatusSchema,
  originText: z.string(),
  /** 上车点坐标：司机需要导航去接乘客；乘客端用于在地图上标出自己的位置。 */
  originLat: z.number().nullable(),
  originLng: z.number().nullable(),
  destinationText: z.string(),
  destinationLat: z.number().nullable(),
  destinationLng: z.number().nullable(),
  passengerCount: z.number().int(),
  contacted: z.boolean(),
  expiresAt: isoDateTimeSchema,
  createdAt: isoDateTimeSchema,
  // ── 重构 v2 §5.2：乘客端展示增强 ──────────────────────────────
  remainingSeconds: z.number().int().min(0).optional(),
  contactedVehicle: z
    .object({
      vehicleId: uuidSchema,
      plateNo: z.string(),
      driverName: z.string().nullable(),
      /** 车辆型号：乘客需要核对车型，避免上错车。 */
      vehicleModel: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
  driverLocationAvailable: z.boolean().optional(),
});

export const rideRequestDataSchema = z.object({ request: rideRequestViewSchema });

/** 乘客读取司机临时位置（可能为空）。 */
export const rideVehicleLocationSchema = z
  .object({
    latitude: z.number(),
    longitude: z.number(),
    sharedAt: isoDateTimeSchema,
    expiresAt: isoDateTimeSchema,
  })
  .nullable();
export const rideVehicleLocationDataSchema = z.object({ location: rideVehicleLocationSchema });

/** 司机端登录：车辆账号 + 密码，与会话/员工身份隔离。 */
export const driverLoginInputSchema = z.object({
  account: z.string().min(3).max(64),
  password: z.string().min(6).max(128),
});
export const driverLoginDataSchema = z.object({
  vehicleId: uuidSchema,
  accessToken: z.string().min(16),
  expiresAt: isoDateTimeSchema,
});

export const driverRideItemSchema = z.object({
  rideRequestId: uuidSchema,
  originText: z.string(),
  destinationText: z.string(),
  passengerCount: z.number().int(),
  locale: rideLocaleSchema,
  createdAt: isoDateTimeSchema,
  expiresAt: isoDateTimeSchema,
  contactedByMe: z.boolean(),
  /** 已被其他车辆抢先联系并锁定：此时联系/关闭按钮必须不可用（服务端仍会二次裁决）。 */
  contactedByOther: z.boolean(),
  /** 乘客确认过的目的地坐标，供司机一键导航；未确认时为 null。 */
  /** 上车点坐标（司机导航去接乘客）。 */
  originLat: z.number().nullable(),
  originLng: z.number().nullable(),
  destinationLat: z.number().nullable(),
  destinationLng: z.number().nullable(),
});
export const driverRideListDataSchema = z.object({ items: z.array(driverRideItemSchema) });

/** 联系乘客：仅此响应返回号码，列表接口永不返回。 */
export const driverContactDataSchema = z.object({
  rideRequestId: uuidSchema,
  passengerPhone: z.string().nullable(),
});

export const shareLocationInputSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});
export const shareLocationDataSchema = z.object({ expiresAt: isoDateTimeSchema });

export const createComplaintInputSchema = z.object({
  category: z.string().min(1).max(64),
  detail: z.string().min(1).max(1000),
});
export const complaintViewSchema = z.object({
  complaintId: uuidSchema,
  rideRequestId: uuidSchema,
  reporterType: z.enum(['visitor', 'vehicle']),
  category: z.string(),
  status: rideComplaintStatusSchema,
  createdAt: isoDateTimeSchema,
});
export const complaintDataSchema = z.object({ complaint: complaintViewSchema });

/** 运营端：车辆资质与投诉工单。 */
export const rideVehicleViewSchema = z.object({
  vehicleId: uuidSchema,
  operatorCompany: z.string(),
  plateNo: z.string(),
  qualificationStatus: rideQualificationSchema,
  qualificationNote: z.string().nullable(),
  subscriptionStatus: rideSubscriptionSchema,
  status: rideVehicleStatusSchema,
  supportsKazakh: z.boolean(),
  supportsRussian: z.boolean(),
  createdAt: isoDateTimeSchema,
});
export const rideVehicleListDataSchema = z.object({
  items: z.array(rideVehicleViewSchema),
  nextCursor: z.string().nullable(),
});

/** 运营开通车辆账号：账号即车牌号，初始密码由运营设定。 */
export const adminCreateRideVehicleInputSchema = z.object({
  operatorCompany: z.string().min(1).max(120),
  plateNo: z.string().min(2).max(16),
  /** 实际驾驶员姓名（可选；便于线下核对与投诉追责）。 */
  driverName: z.string().min(1).max(60).optional(),
  contactPhone: z.string().min(5).max(32),
  password: z.string().min(8).max(72),
  supportsKazakh: z.boolean().optional(),
  supportsRussian: z.boolean().optional(),
});

export const adminRideVehiclePatchInputSchema = z.object({
  driverName: z.string().min(1).max(60).nullable().optional(),
  qualificationStatus: rideQualificationSchema.optional(),
  qualificationNote: z.string().max(500).nullable().optional(),
  subscriptionStatus: rideSubscriptionSchema.optional(),
  status: rideVehicleStatusSchema.optional(),
});
export const rideVehicleDataSchema = z.object({ vehicle: rideVehicleViewSchema });

export const adminComplaintItemSchema = z.object({
  complaintId: uuidSchema,
  rideRequestId: uuidSchema,
  reporterType: z.enum(['visitor', 'vehicle']),
  category: z.string(),
  detail: z.string(),
  status: rideComplaintStatusSchema,
  handledBy: uuidSchema.nullable(),
  handledAt: isoDateTimeSchema.nullable(),
  resolution: z.string().nullable(),
  createdAt: isoDateTimeSchema,
});
export const adminComplaintListDataSchema = z.object({
  items: z.array(adminComplaintItemSchema),
  nextCursor: z.string().nullable(),
});
export const adminComplaintPatchInputSchema = z.object({
  status: rideComplaintStatusSchema.optional(),
  resolution: z.string().max(1000).nullable().optional(),
});
export const adminComplaintDataSchema = z.object({ complaint: adminComplaintItemSchema });

export const rideIdParamsSchema = z.object({ id: uuidSchema });

/** 附近已认证车辆（乘客端地图）：仅 verified + 最近 10 分钟上报过位置的车辆。 */
export const nearbyVehiclesQuerySchema = z.object({
  latitude: z.coerce.number().min(-90).max(90),
  longitude: z.coerce.number().min(-180).max(180),
  radiusMeters: z.coerce.number().int().min(100).max(50000).optional(),
});

/**
 * 附近运力聚合单元（P0-6）。
 *
 * 隐私口径：**不再返回车辆个体**。旧契约返回 vehicleId + 车牌 + 精确经纬度，
 * 任何访客移动查询中心点即可枚举并追踪已认证车辆（司机人身安全风险）。
 * 现在只返回约 1.1km 网格中心的车辆数量，无法反推单车轨迹。
 */
export const nearbyVehicleCellSchema = z.object({
  latitude: z.number(),
  longitude: z.number(),
  count: z.number().int().min(1),
});

export const nearbyVehiclesDataSchema = z.object({ cells: z.array(nearbyVehicleCellSchema) });
