// src/auth.js — NextAuth v5 configuration
// Uses Credentials provider for role-based login (Patient / Doctor / Admin)

import NextAuth from 'next-auth';
import Credentials from 'next-auth/providers/credentials';
import { PrismaAdapter } from '@auth/prisma-adapter';
import prisma from '@/lib/prisma';
import bcrypt from 'bcryptjs';
import { authConfig } from './auth.config';

export const { handlers, signIn, signOut, auth } = NextAuth({
  ...authConfig,
  adapter: PrismaAdapter(prisma),
  secret: process.env.AUTH_SECRET,
  providers: [
    Credentials({
      name: 'MediLink Credentials',
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' },
      },
      async authorize(credentials) {
        if (!credentials?.email || !credentials?.password) {
          return null;
        }

        const user = await prisma.user.findUnique({
          where: { email: String(credentials.email).trim() }
        });

        if (!user || !user.password) {
          return null;
        }

        // Brute-force protection: 5 wrong passwords lock the account for 15 minutes.
        if (user.lockedUntil && user.lockedUntil > new Date()) {
          return null;
        }

        const isPasswordValid = await bcrypt.compare(credentials.password, user.password);

        if (!isPasswordValid) {
          const fails = (user.failedLoginCount || 0) + 1;
          await prisma.user.update({
            where: { id: user.id },
            data: fails >= 5
              ? { failedLoginCount: 0, lockedUntil: new Date(Date.now() + 15 * 60 * 1000) }
              : { failedLoginCount: fails },
          }).catch(() => {});
          return null;
        }

        if (user.failedLoginCount || user.lockedUntil) {
          await prisma.user.update({ where: { id: user.id }, data: { failedLoginCount: 0, lockedUntil: null } }).catch(() => {});
        }

        // Return the user object that gets encoded into the JWT
        return {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role.toLowerCase(), // Ensure 'patient', 'doctor', 'admin' casing
          department: user.department,
          patientId: user.patientId,
          doctorId: user.doctorId,
        };
      },
    }),
  ],
});
