import { Navigate, Route, Routes } from 'react-router-dom';
import { AdminLayout } from './app/AdminLayout.tsx';
import { RequireAuth, RequirePermission, SessionRestoring } from './app/guards.tsx';
import { defaultPathForRole } from './lib/rbac.ts';
import { LoginPage } from './pages/LoginPage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { MerchantsPage } from './pages/MerchantsPage.tsx';
import { MerchantReviewPage } from './pages/MerchantReviewPage.tsx';
import { PromotionsPage } from './pages/PromotionsPage.tsx';
import { OrdersPage } from './pages/OrdersPage.tsx';
import { JdUnionReconciliationPage } from './pages/JdUnionReconciliationPage.tsx';
import { DispatchPage } from './pages/DispatchPage.tsx';
import { ProductsPage } from './pages/ProductsPage.tsx';
import { ConversationsPage } from './pages/ConversationsPage.tsx';
import { VisitorsPage } from './pages/VisitorsPage.tsx';
import { AuditLogsPage } from './pages/AuditLogsPage.tsx';
import { RideVehiclesPage } from './pages/RideVehiclesPage.tsx';
import { RideComplaintsPage } from './pages/RideComplaintsPage.tsx';
import { DriverLoginPage } from './pages/DriverLoginPage.tsx';
import { DriverRidesPage } from './pages/DriverRidesPage.tsx';
import { MerchantProfilePage } from './pages/MerchantProfilePage.tsx';
import { MerchantCheckupPage } from './pages/MerchantCheckupPage.tsx';
import { InventoryPage } from './pages/InventoryPage.tsx';
import { RatePlansPage } from './pages/RatePlansPage.tsx';
import { HotelOpsPage } from './pages/HotelOpsPage.tsx';
import { InventoryBatchPage } from './pages/InventoryBatchPage.tsx';
import { MerchantOrdersPage } from './pages/MerchantOrdersPage.tsx';
import { MerchantOfferingsPage } from './pages/MerchantOfferingsPage.tsx';
import { MerchantDispatchPage } from './pages/MerchantDispatchPage.tsx';
import { MerchantDashboardPage } from './pages/MerchantDashboardPage.tsx';
import { useSession } from './app/session.tsx';

function HomeRedirect() {
  const { user, restoring } = useSession();
  if (restoring) return <SessionRestoring />;
  if (!user) return <Navigate to="/login" replace />;
  return <Navigate to={defaultPathForRole(user.role)} replace />;
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        element={
          <RequireAuth>
            <AdminLayout />
          </RequireAuth>
        }
      >
        <Route
          path="/dashboard"
          element={
            <RequirePermission permission="admin.analytics.read">
              <DashboardPage />
            </RequirePermission>
          }
        />
        <Route
          path="/merchants"
          element={
            <RequirePermission permission="admin.merchant.read">
              <MerchantsPage />
            </RequirePermission>
          }
        />
        <Route
          path="/merchant-review"
          element={
            <RequirePermission permission="admin.merchant.write">
              <MerchantReviewPage />
            </RequirePermission>
          }
        />
        <Route
          path="/promotions"
          element={
            <RequirePermission permission="admin.promotion.read">
              <PromotionsPage />
            </RequirePermission>
          }
        />
        <Route
          path="/orders"
          element={
            <RequirePermission permission="admin.order.read">
              <OrdersPage />
            </RequirePermission>
          }
        />
        <Route
          path="/jd-union"
          element={
            <RequirePermission permission="admin.order.read">
              <JdUnionReconciliationPage />
            </RequirePermission>
          }
        />
        <Route
          path="/dispatch"
          element={
            <RequirePermission permission="admin.dispatch.assign">
              <DispatchPage />
            </RequirePermission>
          }
        />
        <Route
          path="/products"
          element={
            <RequirePermission permission="admin.catalog.write">
              <ProductsPage />
            </RequirePermission>
          }
        />
        <Route
          path="/conversations"
          element={
            <RequirePermission permission="admin.conversation.read">
              <ConversationsPage />
            </RequirePermission>
          }
        />
        <Route
          path="/ride-vehicles"
          element={
            <RequirePermission permission="admin.ride.read">
              <RideVehiclesPage />
            </RequirePermission>
          }
        />
        <Route
          path="/ride-complaints"
          element={
            <RequirePermission permission="admin.ride.read">
              <RideComplaintsPage />
            </RequirePermission>
          }
        />
        <Route
          path="/visitors"
          element={
            <RequirePermission permission="admin.visitor.read">
              <VisitorsPage />
            </RequirePermission>
          }
        />
        <Route
          path="/audit-logs"
          element={
            <RequirePermission permission="admin.audit.read">
              <AuditLogsPage />
            </RequirePermission>
          }
        />
        <Route
          path="/merchant/profile"
          element={
            <RequirePermission permission="merchant.profile.read">
              <MerchantProfilePage />
            </RequirePermission>
          }
        />
        <Route
          path="/merchant/inventory"
          element={
            <RequirePermission permission="merchant.inventory.write">
              <InventoryPage />
            </RequirePermission>
          }
        />
        <Route
          path="/hotel-ops"
          element={
            <RequirePermission permission="admin.merchant.read">
              <HotelOpsPage />
            </RequirePermission>
          }
        />
        <Route
          path="/merchant/inventory/batch"
          element={
            <RequirePermission permission="merchant.inventory.write">
              <InventoryBatchPage />
            </RequirePermission>
          }
        />
        <Route
          path="/merchant/rate-plans"
          element={
            <RequirePermission permission="merchant.inventory.write">
              <RatePlansPage />
            </RequirePermission>
          }
        />
        <Route
          path="/merchant/offerings"
          element={
            <RequirePermission permission="merchant.offering.write">
              <MerchantOfferingsPage />
            </RequirePermission>
          }
        />
        <Route
          path="/merchant/orders"
          element={
            <RequirePermission permission="merchant.order.read">
              <MerchantOrdersPage />
            </RequirePermission>
          }
        />
        <Route
          path="/merchant/dispatch"
          element={
            <RequirePermission permission="merchant.dispatch.accept">
              <MerchantDispatchPage />
            </RequirePermission>
          }
        />
        <Route
          path="/merchant/dashboard"
          element={
            <RequirePermission permission="merchant.dashboard.read">
              <MerchantDashboardPage />
            </RequirePermission>
          }
        />
        <Route
          path="/merchant/checkup"
          element={
            <RequirePermission permission="merchant.profile.read">
              <MerchantCheckupPage />
            </RequirePermission>
          }
        />
      </Route>
      {/* 司机入口：独立主体（Bearer role='driver'），不走员工 RBAC 与 AdminLayout */}
      <Route path="/driver/login" element={<DriverLoginPage />} />
      <Route path="/driver/rides" element={<DriverRidesPage />} />
      <Route path="/" element={<HomeRedirect />} />
      <Route path="*" element={<HomeRedirect />} />
    </Routes>
  );
}
