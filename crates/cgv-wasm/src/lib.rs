//! WebAssembly wrapper: three exports, no imports, no JavaScript glue generator.

use std::alloc::{alloc, dealloc, Layout};

#[no_mangle]
pub extern "C" fn cgv_alloc(len: usize) -> *mut u8 {
    if len == 0 {
        return std::ptr::NonNull::dangling().as_ptr();
    }
    unsafe { alloc(Layout::from_size_align_unchecked(len, 1)) }
}

/// # Safety
/// `ptr` and `len` must come from `cgv_alloc` or from a `cgv_call` result.
#[no_mangle]
pub unsafe extern "C" fn cgv_free(ptr: *mut u8, len: usize) {
    if len != 0 {
        dealloc(ptr, Layout::from_size_align_unchecked(len, 1));
    }
}

/// Returns the result's address in the high 32 bits and its length in the low 32.
///
/// # Safety
/// Both pointer/length pairs must describe UTF-8 written into memory from `cgv_alloc`.
#[no_mangle]
pub unsafe extern "C" fn cgv_call(op: *const u8, op_len: usize, input: *const u8, input_len: usize) -> u64 {
    let op = std::str::from_utf8_unchecked(std::slice::from_raw_parts(op, op_len));
    let input = std::str::from_utf8_unchecked(std::slice::from_raw_parts(input, input_len));
    let out = cgv_core::call(op, input).into_bytes().into_boxed_slice();
    let len = out.len();
    let ptr = Box::into_raw(out) as *mut u8;
    ((ptr as u64) << 32) | len as u64
}
