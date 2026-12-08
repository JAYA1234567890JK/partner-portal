const authService = require('../services/authService');
const partnerOtpService = require('../services/partnerOtpService');

async function requestPartnerOtp(req, res, next) {
  try {
    const result = await partnerOtpService.requestPartnerOtp(req.validatedBody.phone);
    return res.json({
      success: true,
      message: 'If this number belongs to an active partner account, a verification code has been sent.',
      data: {
        phone: result.phone,
        expiresInSeconds: result.expiresInSeconds,
        ...(result.isDemo ? { isDemo: true, demoOtp: result.demoOtp } : {}),
      },
    });
  } catch (error) { return next(error); }
}

async function verifyPartnerOtp(req, res, next) {
  try {
    const result = await partnerOtpService.verifyPartnerOtp(req.validatedBody.phone, req.validatedBody.otp);
    authService.setAuthCookie(res, result.token);
    const data = { user: result.user };
    if (req.get('x-client-platform') === 'mobile') data.accessToken = result.token;
    return res.json({ success: true, message: 'Login successful.', data });
  } catch (error) { return next(error); }
}

async function register(req, res, next) {
  try {
    const result = await authService.registerPartner(req.validatedBody);
    return res.status(201).json({
      success: true,
      message: 'Partner account created successfully.',
      data: {
        user: result.user,
        partner: result.partner,
      },
    });
  } catch (error) { return next(error); }
}

async function login(req, res, next) {
  try {
    const result = await authService.login(req.validatedBody);
    authService.setAuthCookie(res, result.token);
    return res.json({
      success: true,
      message: 'Login successful.',
      data: { user: result.user },
    });
  } catch (error) { return next(error); }
}

async function adminLogin(req, res, next) {
  try {
    const result = await authService.loginAdmin(req.validatedBody);
    authService.setAuthCookie(res, result.token);
    return res.json({ success: true, message: 'Login successful.', data: { user: result.user } });
  } catch (error) { return next(error); }
}

function logout(_req, res) {
  authService.clearAuthCookie(res);
  return res.json({ success: true, message: 'Logout successful.' });
}

async function me(req, res, next) {
  try {
    const user = await authService.getCurrentPartner(req.auth.userId);
    return res.json({ success: true, data: { user } });
  } catch (error) { return next(error); }
}

async function adminMe(req, res, next) {
  try {
    const user = await authService.getCurrentAdmin(req.auth.userId);
    return res.json({ success: true, data: { user } });
  } catch (error) { return next(error); }
}

module.exports = { register, login, requestPartnerOtp, verifyPartnerOtp, adminLogin, logout, me, adminMe };
