// Funções aleatórias simples. Math.random basta: isto é simulação, não criptografia.

export const sortear = (p) => Math.random() < p;

export const escolher = (lista) => lista[Math.floor(Math.random() * lista.length)];

// Normal padrão (Box-Muller).
function normal() {
  const u = 1 - Math.random();
  const v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// Log-normal parametrizada pela mediana; sigma controla a cauda.
export const lognormal = (mediana, sigma) => mediana * Math.exp(sigma * normal());

// Poisson (Knuth) para taxas pequenas; aproximação normal para taxas grandes.
export function poisson(lambda) {
  if (lambda > 50) return Math.max(0, Math.round(lambda + Math.sqrt(lambda) * normal()));
  const limite = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= Math.random();
  } while (p > limite);
  return k - 1;
}
