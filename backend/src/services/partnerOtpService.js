const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const config = require('../config/env');
const { getPrismaClient } = require('../config/database');
const { createAccessToken } = require('./authService');

const OTP_TTL_MS = 5 * 60 * 1000;
const RESEND_WAIT_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;
const challenges = new Map();

function normalizePhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
  if (digits.length >= 8 && digits.length <= 15) return `+${digits}`;
  const error = new Error('Enter a valid mobile number.');
  error.status = 400;
  throw error;
}

function phoneLookupValues(phone) {
  const digits = phone.replace(/\D/g, '');
  const values = new Set([phone, digits]);
  if (digits.startsWith('91') && digits.length === 12) values.add(digits.slice(2));
  return [...values];
}

function otpDigest(phone, otp) {
  return crypto.createHmac('sha256', config.JWT_SECRET).update(`${phone}:${otp}`).digest();
}

function hasSmsConfiguration() {
  return Boolean(config.TWILIO_ACCOUNT_SID && config.TWILIO_AUTH_TOKEN && config.TWILIO_FROM_NUMBER);
}

async function ensureDemoPartner(prisma, phone) {
  // Give each test phone its own isolated partner record and onboarding state.
  const phoneDigits = phone.replace(/\D/g, '');
  const email = `demo-${phoneDigits}@sheltor.local`;
  let user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, role: true, isActive: true, partner: { select: { id: true } } },
  });

  if (!user) {
    try {
      const passwordHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 12);
      user = await prisma.user.create({
        data: {
          fullName: 'New Sheltor Partner',
          email,
          phone,
          passwordHash,
          role: 'PARTNER',
          isActive: true,
          partner: {
            create: {
              businessName: 'New Partner Property',
              contactName: 'New Sheltor Partner',
              businessEmail: email,
              businessPhone: phone,
              businessType: 'Hotel',
              city: 'Bengaluru',
              state: 'Karnataka',
            },
          },
        },
        select: { id: true, role: true, isActive: true, partner: { select: { id: true } } },
      });
    } catch (error) {
      if (error.code !== 'P2002') throw error;
      user = await prisma.user.findUnique({
        where: { email },
        select: { id: true, role: true, isActive: true, partner: { select: { id: true } } },
      });
    }
  }

  if (!user || user.role !== 'PARTNER' || !user.isActive || !user.partner) {
    const error = new Error('The development demo partner account could not be initialized.');
    error.status = 503;
    throw error;
  }
  return user.id;
}

async function sendSms(phone, otp) {
  if (!hasSmsConfiguration()) {
    if (config.NODE_ENV === 'production') {
      const error = new Error('SMS delivery is not configured. Add the Twilio credentials to the backend environment.');
      error.status = 503;
      throw error;
    }
    console.info(`[partner-otp] Development verification code for ${phone}: ${otp}`);
    return;
  }

  const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${config.TWILIO_ACCOUNT_SID}/Messages.json`;
  const credentials = Buffer.from(`${config.TWILIO_ACCOUNT_SID}:${config.TWILIO_AUTH_TOKEN}`).toString('base64');
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${credentials}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      To: phone,
      From: config.TWILIO_FROM_NUMBER,
      Body: `Your Sheltor sign-in code is ${otp}. It expires in 5 minutes. Do not share it.`,
    }),
  });
  if (!response.ok) {
    const error = new Error('We could not send a verification code. Please try again shortly.');
    error.status = 502;
    throw error;
  }
}

async function requestPartnerOtp(rawPhone) {
  const phone = normalizePhone(rawPhone);
  for (const [storedPhone, challenge] of challenges) {
    if (challenge.expiresAt <= Date.now()) challenges.delete(storedPhone);
  }
  if (config.NODE_ENV === 'production' && !hasSmsConfiguration()) {
    const error = new Error('SMS sign-in is not configured. Add Twilio credentials to the backend environment.');
    error.status = 503;
    throw error;
  }

  const previous = challenges.get(phone);
  if (previous && previous.resendAt > Date.now()) {
    const error = new Error('Please wait before requesting another code.');
    error.status = 429;
    throw error;
  }

  const prisma = getPrismaClient();
  if (!prisma) {
    const error = new Error('Database is not configured.');
    error.status = 503;
    throw error;
  }

  const matchingUsers = await prisma.user.findMany({
    where: { phone: { in: phoneLookupValues(phone) }, role: 'PARTNER', isActive: true, partner: { isNot: null } },
    select: { id: true },
    take: 2,
  });

  if (matchingUsers.length !== 1) {
    // Local-only fallback: each unregistered test number gets its own partner account.
    // Production never accepts this path and still requires a real partner plus SMS delivery.
    if (config.NODE_ENV === 'development' && matchingUsers.length === 0) {
      const userId = await ensureDemoPartner(prisma, phone);
      // Generate a fresh local-only code for each test-number request. No SMS is sent.
      const otp = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      challenges.set(phone, {
        userId,
        digest: otpDigest(phone, otp),
        expiresAt: Date.now() + OTP_TTL_MS,
        resendAt: Date.now() + RESEND_WAIT_MS,
        attempts: 0,
      });
      return { phone, expiresInSeconds: OTP_TTL_MS / 1000, isDemo: true, demoOtp: otp };
    }
    // Keep the response the same for ambiguous and unknown numbers to limit account discovery.
    return { phone, expiresInSeconds: OTP_TTL_MS / 1000 };
  }
  const [user] = matchingUsers;

  const otp = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  await sendSms(phone, otp);
  challenges.set(phone, {
    userId: user.id,
    digest: otpDigest(phone, otp),
    expiresAt: Date.now() + OTP_TTL_MS,
    resendAt: Date.now() + RESEND_WAIT_MS,
    attempts: 0,
  });
  return { phone, expiresInSeconds: OTP_TTL_MS / 1000 };
}

async function verifyPartnerOtp(rawPhone, otp) {
  const phone = normalizePhone(rawPhone);
  const challenge = challenges.get(phone);
  const suppliedDigest = otpDigest(phone, otp);
  if (!challenge || challenge.expiresAt <= Date.now() || challenge.attempts >= MAX_ATTEMPTS) {
    challenges.delete(phone);
    const error = new Error('The code is invalid or expired. Request a new code and try again.');
    error.status = 401;
    throw error;
  }

  challenge.attempts += 1;
  if (!crypto.timingSafeEqual(challenge.digest, suppliedDigest)) {
    if (challenge.attempts >= MAX_ATTEMPTS) challenges.delete(phone);
    const error = new Error('The code is invalid or expired. Request a new code and try again.');
    error.status = 401;
    throw error;
  }

  challenges.delete(phone);
  const prisma = getPrismaClient();
  const user = await prisma.user.findUnique({
    where: { id: challenge.userId },
    select: { id: true, role: true, isActive: true, partner: { select: { id: true } } },
  });
  if (!user || !user.isActive || user.role !== 'PARTNER' || !user.partner) {
    const error = new Error('The code is invalid or expired. Request a new code and try again.');
    error.status = 401;
    throw error;
  }
  return { token: createAccessToken(user), user: { id: user.id, role: user.role } };
}

module.exports = { requestPartnerOtp, verifyPartnerOtp };
