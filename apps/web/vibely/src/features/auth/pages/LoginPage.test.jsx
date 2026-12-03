import React from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { LoginPage } from '@/features/auth/pages/LoginPage'
import { AuthContext } from '@/features/auth/store/auth-context'
import { ThemeProvider } from '@/shared/theme/ThemeContext.jsx'

const authMock = {
  token: null,
  user: null,
  login: async () => ({}),
  register: async () => ({}),
  refreshProfile: async () => null,
  logout: () => {},
  completeOAuthLogin: () => {},
}

describe('LoginPage', () => {
  it('submits account credentials and returns to the requested page', async () => {
    const login = vi.fn().mockResolvedValue({ role: 'USER' })
    const user = userEvent.setup()
    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/login?redirect_url=%2Fsettings']}>
          <AuthContext.Provider value={{ ...authMock, login }}>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/settings" element={<h1>返回设置</h1>} />
            </Routes>
          </AuthContext.Provider>
        </MemoryRouter>
      </ThemeProvider>,
    )

    expect(screen.getByRole('heading', { name: '登录工作台' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '账号申诉' })).toHaveAttribute('href', '/account/appeal')
    await user.type(screen.getByLabelText('账号', { exact: true }), 'creator')
    await user.type(screen.getByLabelText('密码', { exact: true }), 'synthetic-password')
    await user.click(screen.getByRole('button', { name: '登录', exact: true }))
    expect(login).toHaveBeenCalledWith('creator', 'synthetic-password')
    expect(await screen.findByRole('heading', { name: '返回设置' })).toBeInTheDocument()
  })
})
