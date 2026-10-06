import { createTokenCounter } from '../../../src/infrastructure/models/tokenizer/counter.js';

// Resources are distributed with the repository; preparation verifies them offline.
const counter = createTokenCounter('assets/tokenizers/deepseek', 'deepseek-v4-flash');
console.log(JSON.stringify({ status: 'verified', tokenizer: counter.identity }));
