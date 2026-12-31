package com.afishing.reggie.service.impl;

import com.afishing.reggie.common.BaseContext;
import com.afishing.reggie.common.CustomException;
import com.afishing.reggie.entity.AddressBook;
import com.afishing.reggie.entity.Orders;
import com.afishing.reggie.entity.ShoppingCart;
import com.afishing.reggie.entity.User;
import com.afishing.reggie.service.AddressBookService;
import com.afishing.reggie.service.OrderDetailService;
import com.afishing.reggie.service.ShoppingCartService;
import com.afishing.reggie.service.UserService;
import com.baomidou.mybatisplus.core.conditions.Wrapper;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

import java.math.BigDecimal;
import java.util.Arrays;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class CheckoutAmountTest {
    private final OrderServiceImpl service = spy(new OrderServiceImpl());
    private final ShoppingCartService carts = mock(ShoppingCartService.class);
    private final OrderDetailService details = mock(OrderDetailService.class);

    @BeforeEach
    void prepare() {
        BaseContext.setCurrentId(1L);
        UserService users = mock(UserService.class);
        AddressBookService addresses = mock(AddressBookService.class);
        when(users.getById(1L)).thenReturn(new User());
        when(addresses.getById(2L)).thenReturn(new AddressBook());
        ReflectionTestUtils.setField(service, "shoppingCartService", carts);
        ReflectionTestUtils.setField(service, "userService", users);
        ReflectionTestUtils.setField(service, "addressBookService", addresses);
        ReflectionTestUtils.setField(service, "orderDetailService", details);
        doReturn(true).when(service).save(any(Orders.class));
    }

    @AfterEach
    void cleanUp() {
        BaseContext.setCurrentId(null);
    }

    private ShoppingCart line(String price, Integer quantity) {
        ShoppingCart item = new ShoppingCart();
        item.setAmount(price == null ? null : new BigDecimal(price));
        item.setNumber(quantity);
        return item;
    }

    private Orders submit(ShoppingCart... lines) {
        when(carts.list(any(Wrapper.class))).thenReturn(Arrays.asList(lines));
        Orders order = new Orders();
        order.setAddressBookId(2L);
        service.submit(order);
        return order;
    }

    @Test
    void savesEveryCentAndRetainsUnitPrices() {
        Orders order = submit(line("12.30", 2), line("0.1100", 3));
        assertEquals(new BigDecimal("24.93"), order.getAmount());
        verify(service).save(order);
        verify(details).saveBatch(argThat(items -> items.size() == 2 &&
                items.iterator().next().getAmount().compareTo(new BigDecimal("12.30")) == 0));
        verify(carts).remove(any(Wrapper.class));
    }

    @Test
    void carriesAcrossOneYuanAndHandlesFreeItems() {
        assertEquals(new BigDecimal("1.00"), submit(line("0.10", 3), line("0.7", 1),
                line("0", 1)).getAmount());
    }

    @Test
    void rejectsInvalidLinesBeforeWritingOrClearingTheCart() {
        for (ShoppingCart item : Arrays.asList(line("0.001", 2), line("-1", 1),
                line(null, 1), line("1", 0), line("1", -1), line("1", null))) {
            assertThrows(CustomException.class, () -> submit(line("2", 1), item));
        }
        verify(service, never()).save(any(Orders.class));
        verify(carts, never()).remove(any(Wrapper.class));
        verifyNoInteractions(details);
    }
}
