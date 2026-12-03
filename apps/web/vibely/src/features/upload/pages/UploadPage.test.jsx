import React from 'react'
import { render, screen } from '@testing-library/react'
import { fireEvent } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { UploadPage } from '@/features/upload/pages/UploadPage'
import { AuthContext } from '@/features/auth/store/auth-context'
import { ThemeProvider } from '@/shared/theme/ThemeContext.jsx'

describe('UploadPage', () => {
  it('shows login required when submitting without token', async () => {
    render(
      <ThemeProvider><MemoryRouter>
        <AuthContext.Provider
          value={{
            token: null,
            refreshToken: null,
            user: null,
            login: vi.fn(),
            register: vi.fn(),
            refreshSession: vi.fn(),
            refreshProfile: vi.fn(),
            logout: vi.fn(),
          }}
        >
          <UploadPage />
        </AuthContext.Provider>
      </MemoryRouter></ThemeProvider>,
    )

    const fileInput = document.querySelector('input[type="file"]')
    expect(fileInput).toBeTruthy()
    fireEvent.change(fileInput, {
      target: { files: [new File(['demo'], 'demo.mp4', { type: 'video/mp4' })] },
    })
    expect(screen.getAllByText('Bạn cần đăng nhập trước khi đăng tải.').length).toBeGreaterThan(0)
  })
})
