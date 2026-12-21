//! WebAssembly wrapper: JSON `cgv_call` plus flat arena column buffers. No imports.

use std::alloc::{alloc, dealloc, handle_alloc_error, Layout};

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

/// Set in the low word of a `cgv_arena_columns` result when it carries an error message.
const COLUMN_ERROR: u64 = 0x8000_0000;

/// Copies one arena column into 8-byte-aligned memory.
/// Kinds: 0 x, 1 y, 2 size (f32); 3 color, 4 edge-endpoint indices (u32); 5 shape, 6 flags (u8).
///
/// Returns one of:
/// - 0: the column is empty, such as the edge indices of a graph without edges.
/// - `pointer << 32 | byteLength`: the column. Free it with `cgv_free_aligned`.
/// - `pointer << 32 | 0x8000_0000 | byteLength`: the core's error as UTF-8, such as an unknown
///   handle or an arena that has not been resolved. Free it with `cgv_free`.
#[no_mangle]
pub extern "C" fn cgv_arena_columns(handle: u32, kind: u32) -> u64 {
    let bytes = match cgv_core::arena::column_bytes(handle, kind) {
        Ok(bytes) => bytes,
        Err(message) => return column_error(&message),
    };
    if bytes.is_empty() {
        return 0;
    }
    let len = bytes.len();
    if len as u64 >= COLUMN_ERROR {
        return column_error("an arena column is too large to return");
    }
    let Ok(layout) = Layout::from_size_align(len, 8) else {
        return column_error("an arena column is too large to return");
    };
    unsafe {
        let ptr = alloc(layout);
        if ptr.is_null() {
            handle_alloc_error(layout);
        }
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr, len);
        ((ptr as u64) << 32) | (len as u64)
    }
}

/// Hands an error message to the host, allocated the way `cgv_free` releases it. The core's
/// messages are one short line, far below the flag bit.
fn column_error(message: &str) -> u64 {
    let out = message.as_bytes().to_vec().into_boxed_slice();
    let len = out.len() as u64;
    let ptr = Box::into_raw(out) as *mut u8;
    ((ptr as u64) << 32) | COLUMN_ERROR | len
}

/// # Safety
/// `ptr` and `len` must come from `cgv_arena_columns`.
#[no_mangle]
pub unsafe extern "C" fn cgv_free_aligned(ptr: *mut u8, len: usize) {
    if len != 0 && !ptr.is_null() {
        dealloc(ptr, Layout::from_size_align_unchecked(len, 8));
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
