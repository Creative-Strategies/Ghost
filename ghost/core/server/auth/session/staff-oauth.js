const logging = require('@tryghost/logging');
const config = require('../../../shared/config');
const { getSession } = require('./express-session');
const { sessionService } = require('./index').default;
const staffOAuthService = require('./oauth-service')({
  config,
  getSession,
  knex: require('../../data/db').knex,
  models: require('../../models'),
  urlUtils: require('../../../shared/url-utils').default,
});

function redirectSignInError(res, err) {
  const reference = require('node:crypto').randomUUID().slice(0, 8);
  const temporary = [err, err?.cause, err?.err, err?.cause?.cause, err?.err?.cause].some(
    (cause) => {
      const status = cause?.response?.status ?? cause?.statusCode ?? cause?.status;
      return (
        status >= 500 ||
        status === 429 ||
        cause?.name === 'TimeoutError' ||
        [
          'ECONNREFUSED',
          'ECONNRESET',
          'ETIMEDOUT',
          'ENOTFOUND',
          'EAI_AGAIN',
          'OAUTH_TIMEOUT',
        ].includes(cause?.code)
      );
    },
  );
  const reason = temporary ? 'unavailable' : 'access-denied';
  logging.warn(`Staff sign-in failed (${reason}, reference ${reference})`);
  res.redirect(302, staffOAuthService.getSigninErrorUrl(reason, reference));
}

module.exports.startOAuth = async function startOAuth(req, res) {
  try {
    const authorizationUrl = await staffOAuthService.start(req, res);
    res.redirect(302, authorizationUrl);
  } catch (err) {
    redirectSignInError(res, err);
  }
};

module.exports.completeOAuth = async function completeOAuth(req, res) {
  try {
    const { session, user, returnTo } = await staffOAuthService.callback(req, res);

    await sessionService.assignVerifiedUserToSession({
      session,
      user,
      origin: staffOAuthService.getAdminOrigin(),
      userAgent: req.get('user-agent'),
      ip: req.ip,
    });

    res.redirect(302, staffOAuthService.getSuccessUrl(returnTo));
  } catch (err) {
    redirectSignInError(res, err);
  }
};
