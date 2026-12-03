import React, { Suspense } from "react";
import { useGuestAuthUi } from "@/features/auth/store/GuestAuthUiContext.jsx";
import { lazyWithChunkRetry } from "@/shared/utils/lazyWithChunkRetry.js";

const LoginPage = lazyWithChunkRetry(() =>
  import("@/features/auth/pages/LoginPage.jsx").then((m) => ({ default: m.LoginPage })),
);
const SignupPage = lazyWithChunkRetry(() =>
  import("@/mediaflow/Signup.jsx").then((m) => ({ default: m.MediaFlowSignup })),
);

/** Overlay đăng nhập / đăng ký trên feed (kiểu TikTok), không thay cả trang. */
export function GuestAuthModal() {
  const ui = useGuestAuthUi();
  const showSignup = ui?.mode === "signup";
  const showLogin = ui?.mode === "login";

  if (showSignup) {
    return (
      <Suspense fallback={null}>
        <SignupPage asModal />
      </Suspense>
    );
  }
  if (showLogin) {
    return (
      <Suspense fallback={null}>
        <LoginPage asModal />
      </Suspense>
    );
  }
  return null;
}
