/**
 * @ktt/h5 / App —— 五屏路由（home/chat/stay/shop/ride）+ 旧路由兼容（ARCH_SPEC_redesign_v2 §2）
 */
import { Navigate, Route, Routes } from 'react-router-dom';
import { HomePage } from './pages/HomePage.tsx';
import { ChatPage } from './pages/ChatPage.tsx';
import { StayPage } from './pages/StayPage.tsx';
import { ShopPage } from './pages/ShopPage.tsx';
import { RidePage } from './pages/RidePage.tsx';
import { ProfilePage } from './pages/ProfilePage.tsx';
import { DriverPage } from './pages/DriverPage.tsx';
import { OrderPage } from './pages/OrderPage.tsx';
import { HotelDetailPage } from './pages/HotelDetailPage.tsx';
import { HotelBookingPage } from './pages/HotelBookingPage.tsx';
import { MerchantDetailPage } from './pages/MerchantDetailPage.tsx';
import { ProductDetailPage } from './pages/ProductDetailPage.tsx';

export function App() {
  return (
    <Routes>
      <Route path="/" element={<HomePage />} />
      <Route path="/chat" element={<ChatPage />} />
      <Route path="/stay" element={<StayPage />} />
      <Route path="/hotels/:merchantId" element={<HotelDetailPage />} />
      <Route path="/merchants/:merchantId" element={<MerchantDetailPage />} />
      <Route path="/products/:productId" element={<ProductDetailPage />} />
      <Route path="/hotels/:merchantId/book" element={<HotelBookingPage />} />
      <Route path="/shop" element={<ShopPage />} />
      <Route path="/ride" element={<RidePage />} />
      <Route path="/me" element={<ProfilePage />} />
      {/* 旧路由兼容（一个发布周期保留 <Navigate replace>） */}
      <Route path="/hotel" element={<Navigate to="/stay" replace />} />
      <Route path="/shopping" element={<Navigate to="/shop" replace />} />
      <Route path="/driver" element={<DriverPage />} />
      <Route path="/orders/:orderId" element={<OrderPage />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
