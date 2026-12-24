## Attention, briefly

Self-attention lets every token look at every other token. For queries $Q$, keys $K$ and values $V$ with key size $d_k$:

$$
\operatorname{Attention}(Q,K,V) = \operatorname{softmax}\!\left(\frac{QK^\top}{\sqrt{d_k}}\right)V
$$

The cost grows as $O(n^2 d)$ in sequence length $n$[^cost]. Broken TeX stays visible: $\frac{1}{$.

### A tiny implementation

```python title="attention.py"
import torch

def attention(q, k, v, mask=None):
    # scaled dot-product attention
    scores = q @ k.transpose(-2, -1) / k.shape[-1] ** 0.5
    if mask is not None:
        scores = scores.masked_fill(mask == 0, float("-inf"))
    return scores.softmax(dim=-1) @ v
```

```diff
- return scores @ v
+ return scores.softmax(dim=-1) @ v
```

> [!NOTE]
> Masks are applied **before** the softmax.

> [!TIP]
> Use `torch.nn.functional.scaled_dot_product_attention` in practice.

> [!WARNING]
> Long contexts are memory hungry.

> [!IMPORTANT]
> Keep $d_k$ consistent across heads.

> [!CAUTION]
> Never trust unscaled logits.

![Attention heat map](/media/posts/demo/12.webp "A normal figure with a caption")

![Wide figure](/media/posts/demo/13.webp "Wide figure"){wide}

:::gallery
![Left](/media/posts/demo/12.webp "Left")
![Middle](/media/posts/demo/13.webp "Middle")
![Right](/media/posts/demo/14.webp "Right")
:::

#### Results

| Model | Params | Accuracy |
|---|---:|:-:|
| Small | 12M | 81.2% |
| Base | 110M | 88.9% |

- [x] Implement attention
- [ ] Add rotary embeddings
- Nested list
  1. first
  2. second

::youtube[https://youtu.be/dQw4w9WgXcQ]

::card[https://arxiv.org/abs/1706.03762]{title="Attention Is All You Need" desc="The paper that introduced the Transformer architecture, built entirely on attention."}

::gist[https://gist.github.com/octo/aaaaaa1]

> A plain quote with a [link](https://example.com) and ~~strike~~.

---

Inline `code`, **bold**, _italic_ and a footnote[^paper].

[^cost]: For long sequences, see sparse or linear attention.
[^paper]: Vaswani et al., 2017.

:::references
1. Vaswani et al., *Attention Is All You Need*, NeurIPS 2017. <https://arxiv.org/abs/1706.03762>
2. Bahdanau et al., *Neural Machine Translation by Jointly Learning to Align and Translate*, 2015.
:::
