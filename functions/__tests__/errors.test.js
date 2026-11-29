const errors = require('../lib/errors');

describe('error helpers', () => {
  it.each([
    ['unauthenticated', 'unauthenticated'],
    ['permissionDenied', 'permission-denied'],
    ['invalidArgument', 'invalid-argument'],
    ['notFound', 'not-found'],
    ['failedPrecondition', 'failed-precondition'],
    ['resourceExhausted', 'resource-exhausted'],
    ['rateLimited', 'rate-limited'],
    ['conflict', 'conflict'],
  ])('%s builds a plain Error with code %s', (name, code) => {
    const error = errors[name]('Something went wrong');
    expect(error).toBeInstanceOf(Error);
    expect(error.constructor).toBe(Error);
    expect(error.message).toBe('Something went wrong');
    expect(error.code).toBe(code);
    expect(error).not.toHaveProperty('details');
  });

  it('keeps details only when given', () => {
    expect(errors.invalidArgument('Bad', ['a', 'b']).details).toEqual(['a', 'b']);
    expect(errors.appError('nothing-read', 'x')).not.toHaveProperty('details');
    expect(errors.appError('nothing-read', 'x').code).toBe('nothing-read');
  });
});

describe('callableCode', () => {
  it('passes the callable codes through', () => {
    for (const code of errors.CALLABLE_CODES) expect(errors.callableCode({ code })).toBe(code);
  });

  it('turns everything else into internal', () => {
    expect(errors.callableCode(new Error('plain'))).toBe('internal');
    expect(errors.callableCode(errors.rateLimited('x'))).toBe('internal');
    expect(errors.callableCode(errors.conflict('x'))).toBe('internal');
    expect(errors.callableCode(errors.appError('not-a-receipt', 'x'))).toBe('internal');
    expect(errors.callableCode(undefined)).toBe('internal');
  });

  it('allows exactly the six codes the web callables have always passed through', () => {
    expect([...errors.CALLABLE_CODES].sort()).toEqual([
      'failed-precondition', 'invalid-argument', 'not-found', 'permission-denied', 'resource-exhausted', 'unauthenticated',
    ]);
  });
});
